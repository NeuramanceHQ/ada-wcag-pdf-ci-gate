import { readFileSync } from 'node:fs';

function stripScriptsAndStyles(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

function getAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  if (!m) {
    return null;
  }
  return (m[1] ?? m[2] ?? m[3] ?? '').trim();
}

export function inspectHtmlContent(rawHtml, relPath) {
  const cleaned = stripScriptsAndStyles(rawHtml);
  const findings = [];
  let score = 100;

  const htmlTag = cleaned.match(/<html\b[^>]*>/i);
  const lang = htmlTag ? getAttr(htmlTag[0], 'lang') : null;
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

  const hasMain = /<main\b/i.test(cleaned) || /\brole\s*=\s*["']main["']/i.test(cleaned);
  if (!hasMain) {
    findings.push({ id: 'WCAG-1.3.1-main-landmark', standard: 'WCAG 2.2 AA 1.3.1', severity: 'warning', message: 'Document should include a <main> landmark or role="main".' });
    score -= 10;
  }

  const headings = [...cleaned.matchAll(/<h([1-6])\b[^>]*>/gi)].map((m) => Number(m[1]));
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

  const imgTags = cleaned.match(/<img\b[^>]*>/gi) || [];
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

  const anchorMatches = [...cleaned.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  let emptyLinks = 0;
  for (const m of anchorMatches) {
    const openTag = `<a ${m[1]}>`;
    const innerText = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const hasImgAlt = /<img\b[^>]*\balt\s*=\s*(?:"[^"]+"|'[^']+')/i.test(m[2]);
    const aria = getAttr(openTag, 'aria-label') || getAttr(openTag, 'title');
    if (!innerText && !hasImgAlt && !aria) {
      emptyLinks += 1;
    }
  }
  if (emptyLinks > 0) {
    findings.push({ id: 'WCAG-2.4.4-empty-link', standard: 'WCAG 2.2 AA 2.4.4', severity: 'warning', message: `${emptyLinks} link(s) have no accessible text or aria-label.` });
    score -= Math.min(10, emptyLinks * 3);
  }

  const buttonMatches = [...cleaned.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)];
  let unlabeledButtons = 0;
  for (const m of buttonMatches) {
    const openTag = `<button ${m[1]}>`;
    const innerText = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const aria = getAttr(openTag, 'aria-label') || getAttr(openTag, 'aria-labelledby') || getAttr(openTag, 'title');
    if (!innerText && !aria) {
      unlabeledButtons += 1;
    }
  }
  if (unlabeledButtons > 0) {
    findings.push({ id: 'WCAG-4.1.2-unlabeled-button', standard: 'WCAG 2.2 AA 4.1.2', severity: 'error', message: `${unlabeledButtons} <button> element(s) have no accessible name.` });
    score -= Math.min(10, unlabeledButtons * 4);
  }

  const labelForIds = new Set();
  for (const m of cleaned.matchAll(/<label\b[^>]*>/gi)) {
    const f = getAttr(m[0], 'for');
    if (f) {
      labelForIds.add(f);
    }
  }
  const inputTags = cleaned.match(/<(?:input|select|textarea)\b[^>]*>/gi) || [];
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
