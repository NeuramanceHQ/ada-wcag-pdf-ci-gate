import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import { runAudit } from '../src/index.mjs';
import { AccessTagWasmKernel } from '../src/wasm_kernel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCompliantPdfBuffer() {
  const textStream = deflateSync(Buffer.from('BT /F1 12 Tf (Accessible Document Text) Tj ET', 'latin1'));
  const head = Buffer.from(
    '%PDF-1.7\n' +
    '1 0 obj << /Type /Catalog /MarkInfo << /Marked true >> /StructTreeRoot 2 0 R /Lang (en-US) /ViewerPreferences << /DisplayDocTitle true >> /Outlines 3 0 R /Metadata 4 0 R >> endobj\n' +
    '2 0 obj << /Type /StructTreeRoot /K [ << /S /Figure /Alt (System diagram) >> ] >> endobj\n' +
    '3 0 obj << /Type /Outlines /Count 1 >> endobj\n' +
    '4 0 obj << /Type /Metadata /Subtype /XML >> stream\n<x:xmpmeta><pdfuaid:part>1</pdfuaid:part></x:xmpmeta>\nendstream endobj\n' +
    '5 0 obj << /Type /Page /Tabs /S /Contents 6 0 R >> endobj\n' +
    '6 0 obj << /Filter /FlateDecode /Length ' + textStream.length + ' >> stream\n',
    'latin1'
  );
  const tail = Buffer.from(
    '\nendstream endobj\n' +
    '7 0 obj << /Title (Annual Accessibility Report) >> endobj\n' +
    '%%EOF\n',
    'latin1'
  );
  return Buffer.concat([head, textStream, tail]);
}

function makeBrokenPdfBuffer() {
  return Buffer.from(
    '%PDF-1.4\n' +
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
    '2 0 obj << /Type /Pages /Count 2 >> endobj\n' +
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
  assert.equal(kernel.sizeBytes, 24689);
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
