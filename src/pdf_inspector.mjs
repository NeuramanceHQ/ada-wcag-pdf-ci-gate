import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_PARSE_DEPTH = 64;
const MAX_INFLATE_BYTES = 2 * 1024 * 1024;

const STANDARD_14_FONTS = new Set([
  'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique',
  'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique',
  'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic',
  'Symbol', 'ZapfDingbats',
]);

const FONT_SUBTYPES = new Set([
  'Type1', 'TrueType', 'Type0', 'MMType1', 'CIDFontType0', 'CIDFontType2',
]);

export const PDF_UA_CLAUSES = [
  { bit: 1, id: 'iso_14289_marked', standard: 'ISO 14289-1 §7.1', weight: 14, critical: true, message: 'PDF Catalog must declare /MarkInfo << /Marked true >>.' },
  { bit: 2, id: 'iso_14289_struct_tree', standard: 'ISO 14289-1 §7.1', weight: 15, critical: true, message: 'PDF must include a /StructTreeRoot logical structure tree.' },
  { bit: 4, id: 'iso_14289_lang', standard: 'ISO 14289-1 §7.2', weight: 10, critical: true, message: 'PDF Catalog must specify primary natural language via /Lang.' },
  { bit: 8, id: 'iso_14289_title_display', standard: 'ISO 14289-1 §7.1', weight: 10, critical: true, message: 'PDF must declare /Title and /DisplayDocTitle true.' },
  { bit: 16, id: 'iso_14289_xmp_pdfua', standard: 'ISO 14289-1 §5', weight: 10, critical: false, message: 'XMP metadata must declare pdfuaid:part=1 (or 2).' },
  { bit: 32, id: 'iso_14289_bookmarks', standard: 'ISO 14289-1 §7.1', weight: 7, critical: false, message: 'Multi-page PDF must include /Outlines navigation bookmarks.' },
  { bit: 64, id: 'iso_14289_alt_text', standard: 'ISO 14289-1 §7.3', weight: 12, critical: false, message: 'All /Figure structure elements must include /Alt alternative text.' },
  { bit: 128, id: 'iso_14289_text_layer', standard: 'ISO 14289-1 §7.1', weight: 10, critical: true, message: 'PDF must contain a real text layer (not an untagged image-only scan).' },
  { bit: 256, id: 'iso_14289_fonts', standard: 'ISO 14289-1 §7.21.4', weight: 6, critical: false, message: 'Custom fonts must be embedded (/FontFile, /FontFile2, or /FontFile3).' },
  { bit: 512, id: 'iso_14289_tab_order', standard: 'ISO 14289-1 §7.18.3', weight: 6, critical: false, message: 'Pages must set /Tabs /S for structure-aligned tab order.' },
];

function isWhitespace(code) {
  return code === 0x00 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d || code === 0x20;
}

function isDelimiter(code) {
  return code === 0x28 || code === 0x29 || code === 0x3c || code === 0x3e || code === 0x5b || code === 0x5d || code === 0x7b || code === 0x7d || code === 0x2f || code === 0x25;
}

function skipWsAndComments(src, start, end) {
  let pos = start;
  while (pos < end) {
    const c = src.charCodeAt(pos);
    if (isWhitespace(c)) {
      pos += 1;
      continue;
    }
    if (c === 0x25) {
      pos += 1;
      while (pos < end) {
        const ch = src.charCodeAt(pos);
        if (ch === 0x0a || ch === 0x0d) {
          break;
        }
        pos += 1;
      }
      continue;
    }
    break;
  }
  return pos;
}

function readToken(src, start, end) {
  const pos = skipWsAndComments(src, start, end);
  if (pos >= end) {
    return null;
  }
  let cur = pos;
  while (cur < end) {
    const c = src.charCodeAt(cur);
    if (isWhitespace(c) || isDelimiter(c)) {
      break;
    }
    cur += 1;
  }
  if (cur === pos) {
    return null;
  }
  return { text: src.slice(pos, cur), start: pos, end: cur };
}

function parseName(src, start, end) {
  let cur = start + 1;
  let out = '';
  while (cur < end) {
    const c = src.charCodeAt(cur);
    if (isWhitespace(c) || isDelimiter(c)) {
      break;
    }
    if (c === 0x23 && cur + 2 < end) {
      const hex = src.slice(cur + 1, cur + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16));
        cur += 3;
        continue;
      }
    }
    out += src[cur];
    cur += 1;
  }
  return { value: { kind: 'name', value: out }, pos: cur };
}

function parseLiteralString(src, start, end) {
  let cur = start + 1;
  let depth = 1;
  let out = '';
  while (cur < end && depth > 0) {
    const ch = src[cur];
    if (ch === '\\') {
      cur += 1;
      if (cur >= end) {
        throw new Error('Malformed PDF: unterminated escape in literal string');
      }
      const esc = src[cur];
      if (esc === '\r') {
        cur += src[cur + 1] === '\n' ? 2 : 1;
      } else if (esc === '\n') {
        cur += 1;
      } else if (esc === 'n') {
        out += '\n';
        cur += 1;
      } else if (esc === 'r') {
        out += '\r';
        cur += 1;
      } else if (esc === 't') {
        out += '\t';
        cur += 1;
      } else if (esc === 'b') {
        out += '\b';
        cur += 1;
      } else if (esc === 'f') {
        out += '\f';
        cur += 1;
      } else if (esc >= '0' && esc <= '7') {
        let oct = esc;
        cur += 1;
        for (let k = 0; k < 2 && cur < end && src[cur] >= '0' && src[cur] <= '7'; k += 1) {
          oct += src[cur];
          cur += 1;
        }
        out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
      } else {
        out += esc;
        cur += 1;
      }
      continue;
    }
    if (ch === '(') {
      depth += 1;
      out += ch;
      cur += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth > 0) {
        out += ch;
      }
      cur += 1;
    } else {
      out += ch;
      cur += 1;
    }
  }
  if (depth !== 0) {
    throw new Error('Malformed PDF: unterminated literal string');
  }
  return { value: { kind: 'string', value: out }, pos: cur };
}

function decodeHexBytes(hexDigits) {
  const padded = hexDigits.length % 2 === 1 ? `${hexDigits}0` : hexDigits;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let text = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return text;
  }
  return Buffer.from(bytes).toString('latin1');
}

function parseHexString(src, start, end) {
  let cur = start + 1;
  let hex = '';
  while (cur < end) {
    const ch = src[cur];
    if (ch === '>') {
      return { value: { kind: 'string', value: decodeHexBytes(hex) }, pos: cur + 1 };
    }
    if (/[0-9a-fA-F]/.test(ch)) {
      hex += ch;
    } else if (!isWhitespace(src.charCodeAt(cur))) {
      throw new Error('Malformed PDF: invalid character in hex string');
    }
    cur += 1;
  }
  throw new Error('Malformed PDF: unterminated hex string');
}

function parseValue(src, start, end, depth) {
  if (depth > MAX_PARSE_DEPTH) {
    throw new Error('Malformed PDF: excessive nesting depth');
  }
  const pos = skipWsAndComments(src, start, end);
  if (pos >= end) {
    return null;
  }
  const ch = src[pos];
  if (ch === '<' && src[pos + 1] === '<') {
    const map = new Map();
    let cur = pos + 2;
    while (cur < end) {
      cur = skipWsAndComments(src, cur, end);
      if (cur >= end) {
        throw new Error('Malformed PDF: unterminated dictionary');
      }
      if (src[cur] === '>' && src[cur + 1] === '>') {
        return { value: { kind: 'dict', map }, pos: cur + 2 };
      }
      if (src[cur] !== '/') {
        throw new Error('Malformed PDF: dictionary key must be a name');
      }
      const keyRes = parseName(src, cur, end);
      const valRes = parseValue(src, keyRes.pos, end, depth + 1);
      if (!valRes) {
        throw new Error('Malformed PDF: missing dictionary value');
      }
      map.set(keyRes.value.value, valRes.value);
      cur = valRes.pos;
    }
    throw new Error('Malformed PDF: unterminated dictionary');
  }
  if (ch === '[') {
    const items = [];
    let cur = pos + 1;
    while (cur < end) {
      cur = skipWsAndComments(src, cur, end);
      if (cur >= end) {
        throw new Error('Malformed PDF: unterminated array');
      }
      if (src[cur] === ']') {
        return { value: { kind: 'array', items }, pos: cur + 1 };
      }
      const itemRes = parseValue(src, cur, end, depth + 1);
      if (!itemRes) {
        throw new Error('Malformed PDF: invalid array element');
      }
      items.push(itemRes.value);
      cur = itemRes.pos;
    }
    throw new Error('Malformed PDF: unterminated array');
  }
  if (ch === '(') {
    return parseLiteralString(src, pos, end);
  }
  if (ch === '<') {
    return parseHexString(src, pos, end);
  }
  if (ch === '/') {
    return parseName(src, pos, end);
  }
  const tok = readToken(src, pos, end);
  if (!tok) {
    throw new Error(`Malformed PDF: unexpected token at offset ${pos}`);
  }
  if (tok.text === 'true') {
    return { value: { kind: 'bool', value: true }, pos: tok.end };
  }
  if (tok.text === 'false') {
    return { value: { kind: 'bool', value: false }, pos: tok.end };
  }
  if (tok.text === 'null') {
    return { value: { kind: 'null', value: null }, pos: tok.end };
  }
  if (/^\d+$/.test(tok.text)) {
    const tok2 = readToken(src, tok.end, end);
    if (tok2 && /^\d+$/.test(tok2.text)) {
      const tok3 = readToken(src, tok2.end, end);
      if (tok3 && tok3.text === 'R') {
        return {
          value: { kind: 'ref', num: Number.parseInt(tok.text, 10), gen: Number.parseInt(tok2.text, 10) },
          pos: tok3.end,
        };
      }
    }
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok.text)) {
    return { value: { kind: 'number', value: Number(tok.text) }, pos: tok.end };
  }
  return { value: { kind: 'keyword', value: tok.text }, pos: tok.end };
}

function dictGet(dict, key) {
  if (!dict || dict.kind !== 'dict') {
    return null;
  }
  return dict.map.get(key) ?? null;
}

function dictName(dict, key) {
  const v = dictGet(dict, key);
  return v && v.kind === 'name' ? v.value : null;
}

function dictNumber(dict, key) {
  const v = dictGet(dict, key);
  return v && v.kind === 'number' ? v.value : null;
}

function usesFlateFilter(dict, resolve) {
  const filter = resolve(dictGet(dict, 'Filter'));
  if (!filter) {
    return false;
  }
  if (filter.kind === 'name') {
    return filter.value === 'FlateDecode' || filter.value === 'Fl';
  }
  if (filter.kind === 'array') {
    return filter.items.some((it) => {
      const r = resolve(it);
      return r && r.kind === 'name' && (r.value === 'FlateDecode' || r.value === 'Fl');
    });
  }
  return false;
}

function decodeStreamBytes(obj, resolve) {
  if (!obj || !obj.streamBytes) {
    return null;
  }
  const raw = obj.streamBytes;
  if (usesFlateFilter(obj.value, resolve)) {
    try {
      const inflated = inflateSync(raw, { maxOutputLength: MAX_INFLATE_BYTES });
      return inflated;
    } catch {
      return null;
    }
  }
  return raw;
}

function parsePdfDocument(buf, relPath) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error(`Malformed PDF in ${relPath}: empty file`);
  }
  if (buf.length > MAX_PDF_BYTES) {
    throw new Error(`Malformed PDF in ${relPath}: exceeds 50 MiB limit`);
  }
  const headText = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1');
  if (!headText.includes('%PDF-')) {
    throw new Error(`Invalid PDF header in ${relPath}`);
  }
  const src = buf.toString('latin1');
  if (!src.includes('%%EOF')) {
    throw new Error(`Malformed PDF in ${relPath}: missing %%EOF marker`);
  }

  const objects = new Map();
  const trailers = [];
  let pos = 0;
  const end = src.length;

  while (pos < end) {
    pos = skipWsAndComments(src, pos, end);
    if (pos >= end) {
      break;
    }
    const t1 = readToken(src, pos, end);
    if (!t1) {
      pos += 1;
      continue;
    }
    if (t1.text === 'trailer') {
      const trailerRes = parseValue(src, t1.end, end, 0);
      if (!trailerRes || trailerRes.value.kind !== 'dict') {
        throw new Error(`Malformed PDF in ${relPath}: invalid trailer dictionary`);
      }
      trailers.push(trailerRes.value);
      pos = trailerRes.pos;
      continue;
    }
    if (t1.text === 'startxref') {
      const offTok = readToken(src, t1.end, end);
      pos = offTok ? offTok.end : t1.end;
      continue;
    }
    if (t1.text === 'xref') {
      pos = t1.end;
      while (pos < end) {
        const nextTok = readToken(src, pos, end);
        if (!nextTok || nextTok.text === 'trailer' || nextTok.text === 'startxref') {
          break;
        }
        pos = nextTok.end;
      }
      continue;
    }
    if (/^\d+$/.test(t1.text)) {
      const t2 = readToken(src, t1.end, end);
      const t3 = t2 && /^\d+$/.test(t2.text) ? readToken(src, t2.end, end) : null;
      if (t2 && t3 && t3.text === 'obj') {
        const objNum = Number.parseInt(t1.text, 10);
        const objGen = Number.parseInt(t2.text, 10);
        const valRes = parseValue(src, t3.end, end, 0);
        if (!valRes) {
          throw new Error(`Malformed PDF in ${relPath}: empty indirect object ${objNum} ${objGen}`);
        }
        let cur = skipWsAndComments(src, valRes.pos, end);
        let streamBytes = null;
        const postTok = readToken(src, cur, end);
        if (postTok && postTok.text === 'stream') {
          let dataStart = postTok.end;
          if (src.charCodeAt(dataStart) === 0x0d && src.charCodeAt(dataStart + 1) === 0x0a) {
            dataStart += 2;
          } else if (src.charCodeAt(dataStart) === 0x0a || src.charCodeAt(dataStart) === 0x0d) {
            dataStart += 1;
          } else {
            throw new Error(`Malformed PDF in ${relPath}: missing EOL after stream keyword in object ${objNum} ${objGen}`);
          }
          let endStreamIdx = -1;
          const declaredLen = dictNumber(valRes.value, 'Length');
          if (declaredLen !== null && Number.isInteger(declaredLen) && declaredLen >= 0 && dataStart + declaredLen <= end) {
            const afterLen = skipWsAndComments(src, dataStart + declaredLen, end);
            if (src.startsWith('endstream', afterLen)) {
              streamBytes = buf.subarray(dataStart, dataStart + declaredLen);
              endStreamIdx = afterLen;
            }
          }
          if (endStreamIdx === -1) {
            endStreamIdx = src.indexOf('endstream', dataStart);
            if (endStreamIdx === -1) {
              throw new Error(`Malformed PDF in ${relPath}: unterminated stream in object ${objNum} ${objGen}`);
            }
            let dataEnd = endStreamIdx;
            if (dataEnd > dataStart && src.charCodeAt(dataEnd - 1) === 0x0a) {
              dataEnd -= 1;
            }
            if (dataEnd > dataStart && src.charCodeAt(dataEnd - 1) === 0x0d) {
              dataEnd -= 1;
            }
            streamBytes = buf.subarray(dataStart, dataEnd);
          }
          cur = skipWsAndComments(src, endStreamIdx + 'endstream'.length, end);
          const endObjTok = readToken(src, cur, end);
          if (!endObjTok || endObjTok.text !== 'endobj') {
            throw new Error(`Malformed PDF in ${relPath}: missing endobj after stream in object ${objNum} ${objGen}`);
          }
          cur = endObjTok.end;
        } else if (postTok && postTok.text === 'endobj') {
          cur = postTok.end;
        } else {
          throw new Error(`Malformed PDF in ${relPath}: missing endobj for object ${objNum} ${objGen}`);
        }
        objects.set(`${objNum} ${objGen}`, { num: objNum, gen: objGen, value: valRes.value, streamBytes });
        pos = cur;
        continue;
      }
    }
    pos = t1.end;
  }

  if (objects.size === 0) {
    throw new Error(`Malformed PDF in ${relPath}: no valid indirect objects found`);
  }

  function resolveObj(val, seen = new Set()) {
    let cur = val;
    while (cur && cur.kind === 'ref') {
      const key = `${cur.num} ${cur.gen}`;
      if (seen.has(key)) {
        return null;
      }
      seen.add(key);
      const entry = objects.get(key);
      if (!entry) {
        return null;
      }
      if (entry.value.kind !== 'ref') {
        return entry;
      }
      cur = entry.value;
    }
    return cur ? { num: -1, gen: 0, value: cur, streamBytes: null } : null;
  }

  function resolve(val, seen = new Set()) {
    const entry = resolveObj(val, seen);
    return entry ? entry.value : null;
  }

  for (const obj of [...objects.values()]) {
    if (obj.value.kind === 'dict' && dictName(obj.value, 'Type') === 'ObjStm' && obj.streamBytes) {
      const n = dictNumber(obj.value, 'N');
      const first = dictNumber(obj.value, 'First');
      const decoded = decodeStreamBytes(obj, resolve);
      if (!decoded || n === null || first === null || n <= 0 || first < 0 || first > decoded.length) {
        continue;
      }
      const stmText = decoded.toString('latin1');
      let hPos = 0;
      const pairs = [];
      for (let i = 0; i < n; i += 1) {
        const numTok = readToken(stmText, hPos, first);
        if (!numTok || !/^\d+$/.test(numTok.text)) {
          break;
        }
        const offTok = readToken(stmText, numTok.end, first);
        if (!offTok || !/^\d+$/.test(offTok.text)) {
          break;
        }
        pairs.push({ num: Number.parseInt(numTok.text, 10), off: Number.parseInt(offTok.text, 10) });
        hPos = offTok.end;
      }
      for (let i = 0; i < pairs.length; i += 1) {
        const key = `${pairs[i].num} 0`;
        if (objects.has(key)) {
          continue;
        }
        const startOff = first + pairs[i].off;
        const endOff = i + 1 < pairs.length ? first + pairs[i + 1].off : stmText.length;
        if (startOff >= stmText.length || endOff > stmText.length || startOff >= endOff) {
          continue;
        }
        try {
          const parsed = parseValue(stmText, startOff, endOff, 0);
          if (parsed) {
            objects.set(key, { num: pairs[i].num, gen: 0, value: parsed.value, streamBytes: null });
          }
        } catch {
          continue;
        }
      }
    }
  }

  let hasDictObj = false;
  for (const obj of objects.values()) {
    if (obj.value.kind === 'dict') {
      hasDictObj = true;
      break;
    }
  }
  if (!hasDictObj) {
    throw new Error(`Malformed PDF in ${relPath}: no valid PDF dictionary objects found`);
  }

  return { objects, trailers, resolve, resolveObj };
}

function stripContentStreamComments(text) {
  let out = '';
  let inString = false;
  let parenDepth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) {
        i += 1;
        out += text[i];
      } else if (ch === '(') {
        parenDepth += 1;
      } else if (ch === ')') {
        parenDepth -= 1;
        if (parenDepth === 0) {
          inString = false;
        }
      }
      continue;
    }
    if (ch === '(') {
      inString = true;
      parenDepth = 1;
      out += ch;
      continue;
    }
    if (ch === '%') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
        i += 1;
      }
      out += '\n';
      continue;
    }
    out += ch;
  }
  return out;
}

function collectPages(catalog, objects, resolve) {
  const pages = [];
  const seen = new Set();

  function addPage(dict) {
    if (dict && dict.kind === 'dict' && dictName(dict, 'Type') === 'Page' && !seen.has(dict)) {
      seen.add(dict);
      pages.push(dict);
    }
  }

  function walkPages(nodeVal, depth) {
    if (depth > 32) {
      return;
    }
    const node = resolve(nodeVal);
    if (!node || node.kind !== 'dict' || seen.has(node)) {
      return;
    }
    const t = dictName(node, 'Type');
    if (t === 'Page') {
      addPage(node);
      return;
    }
    if (t === 'Pages') {
      seen.add(node);
      const kids = resolve(dictGet(node, 'Kids'));
      if (kids && kids.kind === 'array') {
        for (const kid of kids.items) {
          walkPages(kid, depth + 1);
        }
      }
    }
  }

  if (catalog) {
    walkPages(dictGet(catalog, 'Pages'), 0);
  }
  for (const obj of objects.values()) {
    if (obj.value.kind === 'dict' && dictName(obj.value, 'Type') === 'Page') {
      addPage(obj.value);
    }
  }
  return pages;
}

function collectStructElements(structRoot, objects, resolve) {
  const elems = [];
  const seen = new Set();

  function walk(val, depth) {
    if (depth > 64) {
      return;
    }
    const node = resolve(val);
    if (!node) {
      return;
    }
    if (node.kind === 'array') {
      for (const item of node.items) {
        walk(item, depth + 1);
      }
      return;
    }
    if (node.kind === 'dict') {
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
      if (dictName(node, 'S')) {
        elems.push(node);
      }
      const k = dictGet(node, 'K');
      if (k) {
        walk(k, depth + 1);
      }
    }
  }

  if (structRoot) {
    walk(structRoot, 0);
  }
  for (const obj of objects.values()) {
    if (obj.value.kind === 'dict' && dictName(obj.value, 'S') && !seen.has(obj.value)) {
      walk(obj.value, 0);
    }
  }
  return elems;
}

function collectFonts(pages, objects, resolve) {
  const fonts = [];
  const seen = new Set();

  function addFont(dict) {
    if (dict && dict.kind === 'dict' && !seen.has(dict)) {
      seen.add(dict);
      fonts.push(dict);
    }
  }

  for (const page of pages) {
    const res = resolve(dictGet(page, 'Resources'));
    const fontMap = res ? resolve(dictGet(res, 'Font')) : null;
    if (fontMap && fontMap.kind === 'dict') {
      for (const fontVal of fontMap.map.values()) {
        addFont(resolve(fontVal));
      }
    }
  }

  for (const obj of objects.values()) {
    const d = obj.value;
    if (d.kind !== 'dict') {
      continue;
    }
    const t = dictName(d, 'Type');
    const st = dictName(d, 'Subtype');
    if (t === 'Font' || (st && FONT_SUBTYPES.has(st)) || dictName(d, 'BaseFont')) {
      addFont(d);
    }
  }
  return fonts;
}

function isFontEmbedded(fontDict, resolve, resolveObj, visited) {
  if (!fontDict || fontDict.kind !== 'dict' || visited.has(fontDict)) {
    return true;
  }
  visited.add(fontDict);
  const subtype = dictName(fontDict, 'Subtype');
  if (subtype === 'Type3') {
    return true;
  }
  if (subtype === 'Type0') {
    const desc = resolve(dictGet(fontDict, 'DescendantFonts'));
    if (!desc || desc.kind !== 'array' || desc.items.length === 0) {
      return false;
    }
    return desc.items.every((item) => isFontEmbedded(resolve(item), resolve, resolveObj, visited));
  }
  const baseFont = dictName(fontDict, 'BaseFont');
  if (baseFont && STANDARD_14_FONTS.has(baseFont)) {
    return true;
  }
  const fd = resolve(dictGet(fontDict, 'FontDescriptor'));
  if (!fd || fd.kind !== 'dict') {
    return false;
  }
  for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
    const ffVal = dictGet(fd, key);
    if (!ffVal) {
      continue;
    }
    const ffObj = resolveObj(ffVal);
    if (ffObj && ffObj.streamBytes && ffObj.streamBytes.length > 0) {
      return true;
    }
  }
  return false;
}

function hasTextInPageStreams(pages, resolve, resolveObj) {
  for (const page of pages) {
    const contentsVal = dictGet(page, 'Contents');
    if (!contentsVal) {
      continue;
    }
    const resolvedContents = resolve(contentsVal);
    const streamRefs = resolvedContents && resolvedContents.kind === 'array'
      ? resolvedContents.items
      : [contentsVal];
    for (const ref of streamRefs) {
      const stmObj = resolveObj(ref);
      const decoded = decodeStreamBytes(stmObj, resolve);
      if (!decoded) {
        continue;
      }
      const clean = stripContentStreamComments(decoded.toString('latin1'));
      if (/\bBT\b[\s\S]{0,4000}?(?:\bTj\b|\bTJ\b|['"])[\s\S]{0,4000}?\bET\b/.test(clean)) {
        return true;
      }
    }
  }
  return false;
}

export function inspectPdfBuffer(buf, relPath, kernel) {
  const { objects, trailers, resolve, resolveObj } = parsePdfDocument(buf, relPath);

  let catalog = null;
  for (let i = trailers.length - 1; i >= 0; i -= 1) {
    const root = resolve(dictGet(trailers[i], 'Root'));
    if (root && root.kind === 'dict' && (!dictName(root, 'Type') || dictName(root, 'Type') === 'Catalog')) {
      catalog = root;
      break;
    }
  }
  if (!catalog) {
    for (const obj of objects.values()) {
      if (obj.value.kind === 'dict' && dictName(obj.value, 'Type') === 'Catalog') {
        catalog = obj.value;
        break;
      }
    }
  }

  let infoDict = null;
  for (let i = trailers.length - 1; i >= 0; i -= 1) {
    const info = resolve(dictGet(trailers[i], 'Info'));
    if (info && info.kind === 'dict') {
      infoDict = info;
      break;
    }
  }
  if (!infoDict) {
    for (const obj of objects.values()) {
      const d = obj.value;
      if (d.kind !== 'dict') {
        continue;
      }
      const t = dictName(d, 'Type');
      if (t === 'Page' || t === 'Annot' || t === 'Outlines') {
        continue;
      }
      const titleVal = resolve(dictGet(d, 'Title'));
      if (titleVal && titleVal.kind === 'string' && titleVal.value.trim().length > 0) {
        infoDict = d;
        break;
      }
    }
  }

  const pages = collectPages(catalog, objects, resolve);
  const pageCount = pages.length;

  const markInfo = catalog ? resolve(dictGet(catalog, 'MarkInfo')) : null;
  const markedVal = markInfo && markInfo.kind === 'dict' ? resolve(dictGet(markInfo, 'Marked')) : null;
  const hasMarked = Boolean(markedVal && markedVal.kind === 'bool' && markedVal.value === true);

  const structRoot = catalog ? resolve(dictGet(catalog, 'StructTreeRoot')) : null;
  const hasStructTree = Boolean(
    structRoot &&
    structRoot.kind === 'dict' &&
    (!dictName(structRoot, 'Type') || dictName(structRoot, 'Type') === 'StructTreeRoot')
  );

  const langVal = catalog ? resolve(dictGet(catalog, 'Lang')) : null;
  const hasLang = Boolean(
    langVal &&
    langVal.kind === 'string' &&
    /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(langVal.value.trim())
  );

  const metaObj = catalog ? resolveObj(dictGet(catalog, 'Metadata')) : null;
  const metaDecoded = metaObj && metaObj.value.kind === 'dict' ? decodeStreamBytes(metaObj, resolve) : null;
  const xmpText = metaDecoded ? metaDecoded.toString('utf-8') : '';

  const infoTitle = infoDict ? resolve(dictGet(infoDict, 'Title')) : null;
  const catalogTitle = catalog ? resolve(dictGet(catalog, 'Title')) : null;
  const hasTitle = Boolean(
    (infoTitle && infoTitle.kind === 'string' && infoTitle.value.trim().length > 0) ||
    (catalogTitle && catalogTitle.kind === 'string' && catalogTitle.value.trim().length > 0) ||
    /<dc:title\b[^>]*>[\s\S]*?<rdf:li\b[^>]*>[^<\s][^<]*<\/rdf:li>/i.test(xmpText)
  );
  const vp = catalog ? resolve(dictGet(catalog, 'ViewerPreferences')) : null;
  const ddtVal = vp && vp.kind === 'dict' ? resolve(dictGet(vp, 'DisplayDocTitle')) : null;
  const hasDisplayDocTitle = Boolean(ddtVal && ddtVal.kind === 'bool' && ddtVal.value === true);

  const hasXmpPdfUa = Boolean(
    xmpText &&
    (/<pdfuaid:part>\s*[12]\s*<\/pdfuaid:part>/i.test(xmpText) || /pdfuaid:part\s*=\s*["'][12]["']/i.test(xmpText))
  );

  const outlines = catalog ? resolve(dictGet(catalog, 'Outlines')) : null;
  const hasValidOutlines = Boolean(
    outlines &&
    outlines.kind === 'dict' &&
    (!dictName(outlines, 'Type') || dictName(outlines, 'Type') === 'Outlines')
  );
  const hasOutlines = pageCount === 1 || (pageCount > 1 && hasValidOutlines);

  const roleMap = new Map();
  if (hasStructTree) {
    const rmDict = resolve(dictGet(structRoot, 'RoleMap'));
    if (rmDict && rmDict.kind === 'dict') {
      for (const [k, v] of rmDict.map.entries()) {
        if (v && v.kind === 'name') {
          roleMap.set(k, v.value);
        }
      }
    }
  }
  const structElems = collectStructElements(hasStructTree ? structRoot : null, objects, resolve);
  const figures = structElems.filter((el) => {
    const role = dictName(el, 'S');
    return role === 'Figure' || (role && roleMap.get(role) === 'Figure');
  });
  const hasAltText = figures.every((fig) => {
    const alt = resolve(dictGet(fig, 'Alt'));
    if (alt && alt.kind === 'string' && alt.value.trim().length > 0) {
      return true;
    }
    const actual = resolve(dictGet(fig, 'ActualText'));
    return Boolean(actual && actual.kind === 'string' && actual.value.trim().length > 0);
  });

  const hasActualText = structElems.some((el) => {
    const actual = resolve(dictGet(el, 'ActualText'));
    return Boolean(actual && actual.kind === 'string' && actual.value.trim().length > 0);
  });
  const hasTextOps = hasTextInPageStreams(pages, resolve, resolveObj) || hasActualText;

  const fonts = collectFonts(pages, objects, resolve);
  const hasEmbeddedFonts = fonts.every((font) => isFontEmbedded(font, resolve, resolveObj, new Set()));

  const hasTabOrder = pageCount > 0 && pages.every((p) => dictName(p, 'Tabs') === 'S');

  const checks = [
    hasMarked,
    hasStructTree,
    hasLang,
    hasTitle && hasDisplayDocTitle,
    hasXmpPdfUa,
    hasOutlines,
    hasAltText,
    hasTextOps,
    hasEmbeddedFonts,
    hasTabOrder,
  ];

  let mask = 0;
  const failedClauses = [];
  for (let i = 0; i < PDF_UA_CLAUSES.length; i += 1) {
    if (checks[i]) {
      mask |= PDF_UA_CLAUSES[i].bit;
    } else {
      failedClauses.push(PDF_UA_CLAUSES[i]);
    }
  }

  const verdict = kernel.gradePdfUa(mask);
  return {
    file: relPath,
    kind: 'pdf',
    page_count: pageCount,
    clause_mask: mask,
    score: verdict.score,
    status: verdict.status,
    critical_ok: verdict.critical_ok,
    passed_clauses: verdict.passed,
    failed_clauses_count: verdict.failed,
    totality: verdict.totality,
    proof_erased: verdict.proof_erased,
    failed_clauses: failedClauses,
  };
}

export function inspectPdfFile(absPath, relPath, kernel) {
  return inspectPdfBuffer(readFileSync(absPath), relPath, kernel);
}
