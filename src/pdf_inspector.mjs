import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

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

function extractInflatedStreams(buf, maxStreams = 64) {
  const pieces = [];
  let cursor = 0;
  let count = 0;
  const streamTok = Buffer.from('stream');
  const endTok = Buffer.from('endstream');
  while (cursor < buf.length && count < maxStreams) {
    const sIdx = buf.indexOf(streamTok, cursor);
    if (sIdx === -1) {
      break;
    }
    let bodyStart = sIdx + streamTok.length;
    if (buf[bodyStart] === 0x0d && buf[bodyStart + 1] === 0x0a) {
      bodyStart += 2;
    } else if (buf[bodyStart] === 0x0a || buf[bodyStart] === 0x0d) {
      bodyStart += 1;
    } else {
      cursor = bodyStart;
      continue;
    }
    const eIdx = buf.indexOf(endTok, bodyStart);
    if (eIdx === -1) {
      break;
    }
    const slice = buf.subarray(bodyStart, Math.min(eIdx, bodyStart + 512 * 1024));
    cursor = eIdx + endTok.length;
    if (slice.length >= 2 && slice[0] === 0x78) {
      try {
        const inflated = inflateSync(slice);
        pieces.push(inflated.toString('latin1'));
        count += 1;
      } catch {
        continue;
      }
    }
  }
  return pieces.join('\n');
}

export function inspectPdfBuffer(buf, relPath, kernel) {
  const header = buf.subarray(0, 8).toString('latin1');
  if (!header.startsWith('%PDF-')) {
    throw new Error(`Invalid PDF header in ${relPath}`);
  }
  const rawText = buf.toString('latin1');
  const inflatedText = extractInflatedStreams(buf);
  const fullText = inflatedText ? `${rawText}\n${inflatedText}` : rawText;

  const pageMatches = fullText.match(/\/Type\s*\/Page\b(?!s)/g) || [];
  const pageCount = Math.max(1, pageMatches.length);

  const hasMarked = /\/MarkInfo\s*<<[\s\S]{0,160}?\/Marked\s+true\b/i.test(fullText) || /\/Marked\s+true\b/.test(fullText);
  const hasStructTree = /\/StructTreeRoot\b/.test(fullText);
  const hasLang = /\/Lang\s*\([^)]+\)|\/Lang\s*<[0-9a-fA-F]+>/.test(fullText);
  const hasTitle = /\/Title\s*\([^)]+\)|\/Title\s*<[0-9a-fA-F]+>|dc:title[\s\S]{0,200}?<rdf:li[^>]*>[^<\s]+/i.test(fullText);
  const hasDisplayDocTitle = /\/DisplayDocTitle\s+true\b/i.test(fullText);
  const hasXmpPdfUa = /pdfuaid:part\s*[=>]\s*["']?[12]["']?/i.test(fullText) || /<pdfuaid:part>\s*[12]\s*<\/pdfuaid:part>/i.test(fullText);
  const hasOutlines = pageCount <= 1 || /\/Outlines\b/.test(fullText);

  const figureMatches = fullText.match(/\/S\s*\/Figure\b/g) || [];
  const altMatches = fullText.match(/\/Alt\s*\([^)]+\)|\/Alt\s*<[0-9a-fA-F]+>/g) || [];
  const hasAltText = figureMatches.length === 0 || altMatches.length >= figureMatches.length;

  const hasTextOps = /\bBT\b[\s\S]{0,2000}?\b(Tj|TJ|'|")\b/.test(fullText) || /\/ActualText\s*\(/.test(fullText);
  const hasFontsDeclared = /\/Subtype\s*\/(TrueType|Type0|Type1|CIDFontType0|CIDFontType2)\b/.test(fullText);
  const hasEmbeddedFonts = !hasFontsDeclared || /\/FontFile[23]?\b/.test(fullText) || /\/BaseFont\s*\/(Helvetica|Times|Courier|Symbol|ZapfDingbats)/.test(fullText);
  const hasTabOrder = /\/Tabs\s*\/S\b/.test(fullText);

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
