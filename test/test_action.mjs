import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import { inspectHtmlContent } from '../src/html_inspector.mjs';
import { runAudit } from '../src/index.mjs';
import { inspectPdfBuffer } from '../src/pdf_inspector.mjs';
import { AccessTagWasmKernel } from '../src/wasm_kernel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCompliantPdfBuffer() {
  const textStream = deflateSync(Buffer.from('BT /F1 12 Tf (Accessible Document Text) Tj ET', 'latin1'));
  const head = Buffer.from(
    '%PDF-1.7\n' +
    '1 0 obj << /Type /Catalog /MarkInfo << /Marked true >> /StructTreeRoot 2 0 R /Lang (en-US) /ViewerPreferences << /DisplayDocTitle true >> /Outlines 3 0 R /Metadata 4 0 R /Pages 8 0 R >> endobj\n' +
    '2 0 obj << /Type /StructTreeRoot /K [ << /S /Figure /Alt (System diagram) >> ] >> endobj\n' +
    '3 0 obj << /Type /Outlines /Count 1 >> endobj\n' +
    '4 0 obj << /Type /Metadata /Subtype /XML >> stream\n<x:xmpmeta><pdfuaid:part>1</pdfuaid:part></x:xmpmeta>\nendstream endobj\n' +
    '5 0 obj << /Type /Page /Tabs /S /Contents 6 0 R /Resources << /Font << /F1 9 0 R >> >> >> endobj\n' +
    '6 0 obj << /Filter /FlateDecode /Length ' + textStream.length + ' >> stream\n',
    'latin1'
  );
  const tail = Buffer.from(
    '\nendstream endobj\n' +
    '7 0 obj << /Title (Annual Accessibility Report) >> endobj\n' +
    '8 0 obj << /Type /Pages /Kids [5 0 R] /Count 1 >> endobj\n' +
    '9 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n' +
    '%%EOF\n',
    'latin1'
  );
  return Buffer.concat([head, textStream, tail]);
}

function makeBrokenPdfBuffer() {
  return Buffer.from(
    '%PDF-1.4\n' +
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
    '2 0 obj << /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >> endobj\n' +
    '3 0 obj << /Type /Page >> endobj\n' +
    '4 0 obj << /Type /Page >> endobj\n' +
    '%%EOF\n',
    'latin1'
  );
}

const GOOD_HTML = `<!doctype html>
<html lang="en">
<head><title>Accessible Portal</title></head>
<body>
  <main>
    <h1>Accessible Portal</h1>
    <h2>Section One</h2>
    <p>Clean semantic HTML with <a href="/docs">documentation link</a>.</p>
    <img src="/logo.png" alt="Neuramance Logo" />
    <label for="q">Search</label>
    <input id="q" type="text" />
    <button type="submit">Go</button>
  </main>
</body>
</html>`;

const BAD_HTML = `<!doctype html>
<html>
<head></head>
<body>
  <h1>Heading</h1>
  <h3>Skipped H2</h3>
  <img src="/chart.png" />
  <a href="/empty"></a>
  <input type="text" />
  <button></button>
</body>
</html>`;

test('wasm64 kernel verifies all 1024 masks with 0 imports and 0 memory growth', () => {
  const kernel = new AccessTagWasmKernel();
  assert.equal(kernel.sizeBytes, 66245);
  assert.equal(kernel.sha256, 'f1264e5bb0af45add2753ff88804147b8991be8e13e9590def4a3f19d9631730');
  assert.ok(kernel.idrcSectionBytes > 0);
  const pagesBefore = kernel.memoryPages();
  for (let mask = 0; mask < 1024; mask += 1) {
    const res = kernel.gradePdfUa(mask);
    assert.equal(res.valid, true);
    assert.equal(res.totality, 'total');
    assert.equal(res.proof_erased, true);
  }
  const delta = kernel.gradeRemediationDelta(0, 1023);
  assert.equal(delta.valid, true);
  assert.equal(delta.score_delta, 100);
  assert.equal(delta.improved, true);
  assert.equal(kernel.memoryPages(), pagesBefore);
});

test('compliant PDF and HTML pass policy with deterministic receipt and SARIF', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ada-pass-'));
  try {
    writeFileSync(path.join(dir, 'report.pdf'), makeCompliantPdfBuffer());
    writeFileSync(path.join(dir, 'index.html'), GOOD_HTML);
    const sarifOut = path.join(dir, 'out.sarif');
    const reportOut = path.join(dir, 'out.json');
    const r1 = runAudit({ path: dir, sarifOut, reportOut, failOnPolicy: false }).report;
    const r2 = runAudit({ path: dir, sarifOut, reportOut, failOnPolicy: false }).report;
    assert.equal(r1.decision, 'PASS');
    assert.equal(r1.pdf_count, 1);
    assert.equal(r1.html_count, 1);
    assert.equal(r1.pdfs[0].clause_mask, 1023);
    assert.equal(r1.pdfs[0].score, 100);
    assert.equal(r1.pdfs[0].status, 'pass');
    assert.equal(r1.htmls[0].score, 100);
    assert.equal(r1.receipt_sha256, r2.receipt_sha256);
    const sarif = JSON.parse(readFileSync(sarifOut, 'utf-8'));
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs[0].results.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('non-compliant PDF and HTML fail policy and emit SARIF defects', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ada-fail-'));
  try {
    writeFileSync(path.join(dir, 'scan.pdf'), makeBrokenPdfBuffer());
    writeFileSync(path.join(dir, 'broken.html'), BAD_HTML);
    const sarifOut = path.join(dir, 'out.sarif');
    const reportOut = path.join(dir, 'out.json');
    const { report } = runAudit({ path: dir, sarifOut, reportOut, failOnPolicy: false });
    assert.equal(report.decision, 'FAIL');
    assert.equal(report.failing_files, 2);
    assert.equal(report.pdfs[0].critical_ok, false);
    assert.equal(report.pdfs[0].policy_pass, false);
    assert.ok(report.htmls[0].score < 50);
    const sarif = JSON.parse(readFileSync(sarifOut, 'utf-8'));
    assert.ok(sarif.runs[0].results.length >= 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects malformed PDFs including comment-only spoofed input and truncated objects', () => {
  const kernel = new AccessTagWasmKernel();
  const commentOnlyPdf = Buffer.from(
    '%PDF-1.7\n' +
    '% /MarkInfo << /Marked true >> /StructTreeRoot /Lang (en) /Title (Test) /DisplayDocTitle true pdfuaid:part=1 /Type /Page /S /Figure /Alt (Comment only) BT (Comment only) Tj ET /Tabs /S\n' +
    '%%EOF\n',
    'latin1'
  );
  assert.throws(() => inspectPdfBuffer(commentOnlyPdf, 'comment-only.pdf', kernel), /Malformed PDF/);

  const missingEof = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n', 'latin1');
  assert.throws(() => inspectPdfBuffer(missingEof, 'no-eof.pdf', kernel), /Malformed PDF/);

  const unclosedDict = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog\n%%EOF\n', 'latin1');
  assert.throws(() => inspectPdfBuffer(unclosedDict, 'unclosed.pdf', kernel), /Malformed PDF/);
});

test('ignores PDF comments and enforces per-object association for Figure/Alt, Fonts, and Page Tabs', () => {
  const kernel = new AccessTagWasmKernel();

  const commentInjectedShell = Buffer.from(
    '%PDF-1.7\n' +
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
    '2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n' +
    '3 0 obj << /Type /Page >> endobj\n' +
    '4 0 obj << /Type /Page >> endobj\n' +
    '% /MarkInfo << /Marked true >> /StructTreeRoot /Lang (en) /Title (Test) /DisplayDocTitle true pdfuaid:part=1 /S /Figure /Alt (Comment only) BT (Comment only) Tj ET /Tabs /S /Outlines\n' +
    '%%EOF\n',
    'latin1'
  );
  const shellRes = inspectPdfBuffer(commentInjectedShell, 'shell.pdf', kernel);
  const shellFailed = new Set(shellRes.failed_clauses.map((c) => c.id));
  assert.equal(shellRes.critical_ok, false);
  for (const id of [
    'iso_14289_marked',
    'iso_14289_struct_tree',
    'iso_14289_lang',
    'iso_14289_title_display',
    'iso_14289_xmp_pdfua',
    'iso_14289_bookmarks',
    'iso_14289_text_layer',
    'iso_14289_tab_order',
  ]) {
    assert.ok(shellFailed.has(id), `Expected comment-spoofed clause ${id} to fail`);
  }

  const splitFigureAndMixedFonts = Buffer.from(
    '%PDF-1.7\n' +
    '1 0 obj << /Type /Catalog /MarkInfo << /Marked true >> /StructTreeRoot 2 0 R /Lang (en-US) /ViewerPreferences << /DisplayDocTitle true >> /Outlines 3 0 R /Metadata 4 0 R /Pages 5 0 R >> endobj\n' +
    '2 0 obj << /Type /StructTreeRoot /K [ << /S /Figure /Alt (Chart A) >> << /S /Figure >> << /S /P /Alt (Decoy alt on paragraph) >> ] >> endobj\n' +
    '3 0 obj << /Type /Outlines /Count 2 >> endobj\n' +
    '4 0 obj << /Type /Metadata /Subtype /XML >> stream\n<x:xmpmeta><pdfuaid:part>1</pdfuaid:part></x:xmpmeta>\nendstream endobj\n' +
    '5 0 obj << /Type /Pages /Kids [6 0 R 7 0 R] /Count 2 >> endobj\n' +
    '6 0 obj << /Type /Page /Tabs /S /Contents 8 0 R /Resources << /Font << /F1 9 0 R /F2 12 0 R >> >> >> endobj\n' +
    '7 0 obj << /Type /Page /Contents 8 0 R >> endobj\n' +
    '8 0 obj << >> stream\nBT /F1 12 Tf (Hello) Tj ET\nendstream endobj\n' +
    '9 0 obj << /Type /Font /Subtype /TrueType /BaseFont /EmbeddedCustom /FontDescriptor 10 0 R >> endobj\n' +
    '10 0 obj << /Type /FontDescriptor /FontName /EmbeddedCustom /FontFile2 11 0 R >> endobj\n' +
    '11 0 obj << /Length 4 >> stream\nTTF0\nendstream endobj\n' +
    '12 0 obj << /Type /Font /Subtype /TrueType /BaseFont /UnembeddedCustom >> endobj\n' +
    '13 0 obj << /Title (Mixed Defect Doc) >> endobj\n' +
    '%%EOF\n',
    'latin1'
  );
  const mixedRes = inspectPdfBuffer(splitFigureAndMixedFonts, 'mixed.pdf', kernel);
  const mixedFailed = new Set(mixedRes.failed_clauses.map((c) => c.id));
  assert.ok(mixedFailed.has('iso_14289_alt_text'));
  assert.ok(mixedFailed.has('iso_14289_fonts'));
  assert.ok(mixedFailed.has('iso_14289_tab_order'));
  assert.equal(mixedRes.clause_mask & 64, 0);
  assert.equal(mixedRes.clause_mask & 256, 0);
  assert.equal(mixedRes.clause_mask & 512, 0);
});

test('HTML attribute parser rejects data-alt and data-role false accepts', () => {
  const spoofedHtml = `<!doctype html>
<html lang="en">
<head><title>Attribute Spoof Test</title></head>
<body>
  <div data-role="main">
    <h1>Report</h1>
    <img src="chart.png" data-alt="Not an alt attribute">
    <a href="/chart"><img src="icon.png" data-alt="Also not alt"></a>
  </div>
</body>
</html>`;
  const res = inspectHtmlContent(spoofedHtml, 'spoof.html');
  const ids = new Set(res.findings.map((f) => f.id));
  assert.ok(ids.has('WCAG-1.1.1-img-alt'));
  assert.ok(ids.has('WCAG-1.3.1-main-landmark'));
  assert.ok(ids.has('WCAG-2.4.4-empty-link'));
  assert.ok(res.score < 100);
});

test('zero comments in JS sources and zero npm dependencies', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  const files = [
    'src/wasm_kernel.mjs',
    'src/pdf_inspector.mjs',
    'src/html_inspector.mjs',
    'src/outputs.mjs',
    'src/index.mjs',
    'test/test_action.mjs',
  ];
  for (const rel of files) {
    const src = readFileSync(path.join(ROOT, rel), 'utf-8');
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      assert.equal(trimmed.startsWith('//'), false, `Line comment in ${rel}:${i + 1}`);
      assert.equal(trimmed.startsWith('/*'), false, `Block comment in ${rel}:${i + 1}`);
    }
  }
});
