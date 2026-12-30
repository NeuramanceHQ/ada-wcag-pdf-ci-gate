import { readFileSync } from 'node:fs';

function stripScriptsAndStyles(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

function scanStartTags(html) {
  const tags = [];
  const len = html.length;
  let i = 0;
  while (i < len) {
    const open = html.indexOf('<', i);
    if (open === -1) {
      break;
    }
    const next = html[open + 1];
    if (!next || !/[A-Za-z]/.test(next)) {
      i = open + 1;
      continue;
    }
    let nameEnd = open + 1;
    while (nameEnd < len && /[A-Za-z0-9:-]/.test(html[nameEnd])) {
      nameEnd += 1;
    }
    const tagName = html.slice(open + 1, nameEnd).toLowerCase();
    let cur = nameEnd;
    let quote = '';
    while (cur < len) {
      const ch = html[cur];
      if (quote) {
        if (ch === quote) {
          quote = '';
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      cur += 1;
    }
    if (cur >= len) {
      break;
    }
    tags.push({ name: tagName, raw: html.slice(open, cur + 1), start: open, end: cur + 1, attrSlice: html.slice(nameEnd, cur) });
    i = cur + 1;
  }
  return tags;
}

export function parseTagAttributes(attrSlice) {
  const attrs = new Map();
  const len = attrSlice.length;
  let i = 0;
  while (i < len) {
    while (i < len && /[\s/]/.test(attrSlice[i])) {
      i += 1;
    }
    if (i >= len) {
      break;
    }
    const nameStart = i;
    while (i < len && !/[\s=/>"'`]/.test(attrSlice[i])) {
      i += 1;
    }
    const rawName = attrSlice.slice(nameStart, i).toLowerCase();
    if (!rawName) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(attrSlice[i])) {
      i += 1;
    }
    let val = '';
    if (i < len && attrSlice[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(attrSlice[i])) {
        i += 1;
      }
      if (i < len && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        const q = attrSlice[i];
        i += 1;
        const valStart = i;
        while (i < len && attrSlice[i] !== q) {
          i += 1;
        }
        val = attrSlice.slice(valStart, i);
        if (i < len && attrSlice[i] === q) {
          i += 1;
        }
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrSlice[i])) {
          i += 1;
        }
        val = attrSlice.slice(valStart, i);
      }
    }
    if (!attrs.has(rawName)) {
      attrs.set(rawName, val.trim());
    }
  }
  return attrs;
}

function getAttr(tag, name) {
  const attrs = parseTagAttributes(tag.attrSlice);
  const key = name.toLowerCase();
  return attrs.has(key) ? attrs.get(key) : null;
}

function extractPairedElements(html, tagName) {
  const out = [];
  const tags = scanStartTags(html);
  const closeRe = new RegExp(`</${tagName}\\s*>`, 'gi');
  for (const tag of tags) {
    if (tag.name !== tagName) {
      continue;
    }
    closeRe.lastIndex = tag.end;
    const closeMatch = closeRe.exec(html);
    if (!closeMatch) {
      continue;
    }
    out.push({ tag, inner: html.slice(tag.end, closeMatch.index) });
  }
  return out;
}

export function inspectHtmlContent(rawHtml, relPath) {
  const cleaned = stripScriptsAndStyles(rawHtml);
  const startTags = scanStartTags(cleaned);
  const findings = [];
  let score = 100;

  const htmlTag = startTags.find((t) => t.name === 'html') || null;
  const lang = htmlTag ? getAttr(htmlTag, 'lang') : null;
  if (!lang) {
    findings.push({ id: 'WCAG-3.1.1-html-lang', standard: 'WCAG 2.2 AA 3.1.1', severity: 'error', message: 'Document <html> element must declare a non-empty lang attribute.' });
    score -= 15;
  }

  const titleMatch = cleaned.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const titleText = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
  if (!titleText) {
    findings.push({ id: 'WCAG-2.4.2-page-title', standard: 'WCAG 2.2 AA 2.4.2', severity: 'error', message: 'Document must include a non-empty <title> element.' });
    score -= 15;
  }

  const hasMain = startTags.some((t) => {
    if (t.name === 'main') {
      return true;
    }
    const role = (getAttr(t, 'role') || '').toLowerCase();
    return role === 'main';
  });
  if (!hasMain) {
    findings.push({ id: 'WCAG-1.3.1-main-landmark', standard: 'WCAG 2.2 AA 1.3.1', severity: 'warning', message: 'Document should include a <main> landmark or role="main".' });
    score -= 10;
  }

  const headings = startTags
    .filter((t) => /^h[1-6]$/.test(t.name))
    .map((t) => Number(t.name[1]));
  const h1Count = headings.filter((lvl) => lvl === 1).length;
  if (h1Count === 0) {
    findings.push({ id: 'WCAG-1.3.1-missing-h1', standard: 'WCAG 2.2 AA 1.3.1', severity: 'warning', message: 'Document is missing a primary <h1> heading.' });
    score -= 10;
  } else if (h1Count > 1) {
    findings.push({ id: 'WCAG-1.3.1-multiple-h1', standard: 'WCAG 2.2 AA 1.3.1', severity: 'note', message: `Document has ${h1Count} <h1> headings; prefer a single top-level heading.` });
    score -= 5;
  }

  let skippedLevels = 0;
  for (let i = 1; i < headings.length; i += 1) {
    if (headings[i] > headings[i - 1] + 1) {
      skippedLevels += 1;
    }
  }
  if (skippedLevels > 0) {
    findings.push({ id: 'WCAG-1.3.1-skipped-heading-level', standard: 'WCAG 2.2 AA 1.3.1', severity: 'warning', message: `Heading outline skips ${skippedLevels} level(s) (e.g. h1 directly to h3).` });
    score -= Math.min(10, skippedLevels * 3);
  }

  const imgTags = startTags.filter((t) => t.name === 'img');
  let missingAlt = 0;
  for (const tag of imgTags) {
    const alt = getAttr(tag, 'alt');
    const role = (getAttr(tag, 'role') || '').toLowerCase();
    const ariaHidden = (getAttr(tag, 'aria-hidden') || '').toLowerCase();
    if (alt === null && role !== 'presentation' && ariaHidden !== 'true') {
      missingAlt += 1;
    }
  }
  if (missingAlt > 0) {
    findings.push({ id: 'WCAG-1.1.1-img-alt', standard: 'WCAG 2.2 AA 1.1.1', severity: 'error', message: `${missingAlt} <img> element(s) missing alt text.` });
    score -= Math.min(20, missingAlt * 5);
  }

  const anchors = extractPairedElements(cleaned, 'a');
  let emptyLinks = 0;
  for (const { tag, inner } of anchors) {
    const innerText = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const innerImgs = scanStartTags(inner).filter((t) => t.name === 'img');
    const hasImgAlt = innerImgs.some((img) => Boolean(getAttr(img, 'alt')));
    const aria = getAttr(tag, 'aria-label') || getAttr(tag, 'title');
    if (!innerText && !hasImgAlt && !aria) {
      emptyLinks += 1;
    }
  }
  if (emptyLinks > 0) {
    findings.push({ id: 'WCAG-2.4.4-empty-link', standard: 'WCAG 2.2 AA 2.4.4', severity: 'warning', message: `${emptyLinks} link(s) have no accessible text or aria-label.` });
    score -= Math.min(10, emptyLinks * 3);
  }

  const buttons = extractPairedElements(cleaned, 'button');
  let unlabeledButtons = 0;
  for (const { tag, inner } of buttons) {
    const innerText = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const aria = getAttr(tag, 'aria-label') || getAttr(tag, 'aria-labelledby') || getAttr(tag, 'title');
    if (!innerText && !aria) {
      unlabeledButtons += 1;
    }
  }
  if (unlabeledButtons > 0) {
    findings.push({ id: 'WCAG-4.1.2-unlabeled-button', standard: 'WCAG 2.2 AA 4.1.2', severity: 'error', message: `${unlabeledButtons} <button> element(s) have no accessible name.` });
    score -= Math.min(10, unlabeledButtons * 4);
  }

  const labelForIds = new Set();
  for (const tag of startTags) {
    if (tag.name === 'label') {
      const f = getAttr(tag, 'for');
      if (f) {
        labelForIds.add(f);
      }
    }
  }
  const inputTags = startTags.filter((t) => t.name === 'input' || t.name === 'select' || t.name === 'textarea');
  let unlabeledInputs = 0;
  for (const tag of inputTags) {
    const itype = (getAttr(tag, 'type') || 'text').toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(itype)) {
      continue;
    }
    const id = getAttr(tag, 'id');
    const aria = getAttr(tag, 'aria-label') || getAttr(tag, 'aria-labelledby') || getAttr(tag, 'title');
    if (!aria && (!id || !labelForIds.has(id))) {
      unlabeledInputs += 1;
    }
  }
  if (unlabeledInputs > 0) {
    findings.push({ id: 'WCAG-3.3.2-unlabeled-input', standard: 'WCAG 2.2 AA 3.3.2', severity: 'error', message: `${unlabeledInputs} form input(s) lack a matching <label for=...> or aria-label.` });
    score -= Math.min(10, unlabeledInputs * 4);
  }

  const finalScore = Math.max(0, Math.min(100, score));
  const status = finalScore >= 90 ? 'pass' : finalScore >= 70 ? 'at_risk' : 'fail';
  return {
    file: relPath,
    kind: 'html',
    score: finalScore,
    status,
    findings_count: findings.length,
    findings,
  };
}

export function inspectHtmlFile(absPath, relPath) {
  return inspectHtmlContent(readFileSync(absPath, 'utf-8'), relPath);
}
