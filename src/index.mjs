import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { inspectHtmlFile } from './html_inspector.mjs';
import { buildSarif, computeReceiptSha256, writeGitHubOutputs, writeJsonFile } from './outputs.mjs';
import { inspectPdfFile } from './pdf_inspector.mjs';
import { AccessTagWasmKernel } from './wasm_kernel.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.next', '.nuxt', '.venv', 'venv', '__pycache__']);

function parseBool(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  return String(raw).trim().toLowerCase() !== 'false';
}

function parseIntBounded(raw, fallback, lo, hi) {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const n = Number.parseInt(String(raw).trim(), 10);
  if (Number.isNaN(n)) {
    return fallback;
  }
  return Math.max(lo, Math.min(hi, n));
}

function collectFiles(targetPath, scanPdf, scanHtml, excludeAbs) {
  const rootAbs = path.resolve(targetPath);
  const st = statSync(rootAbs);
  const pdfs = [];
  const htmls = [];

  function consider(absFile, baseRoot) {
    if (excludeAbs.has(absFile)) {
      return;
    }
    const ext = path.extname(absFile).toLowerCase();
    const rel = path.relative(baseRoot, absFile).split(path.sep).join('/') || path.basename(absFile);
    if (scanPdf && ext === '.pdf') {
      pdfs.push({ abs: absFile, rel });
    } else if (scanHtml && (ext === '.html' || ext === '.htm')) {
      htmls.push({ abs: absFile, rel });
    }
  }

  if (st.isFile()) {
    consider(rootAbs, path.dirname(rootAbs));
    return { pdfs, htmls };
  }

  function walk(dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) {
          walk(path.join(dir, ent.name));
        }
      } else if (ent.isFile()) {
        consider(path.join(dir, ent.name), rootAbs);
      }
    }
  }

  walk(rootAbs);
  return { pdfs, htmls };
}

export function runAudit(opts = {}) {
  const targetPath = opts.path ?? process.env.INPUT_PATH ?? '.';
  const minPdfScore = parseIntBounded(opts.minPdfScore ?? process.env['INPUT_MIN-PDF-SCORE'], 90, 0, 100);
  const minHtmlScore = parseIntBounded(opts.minHtmlScore ?? process.env['INPUT_MIN-HTML-SCORE'], 85, 0, 100);
  const requireCriticalPdf = parseBool(opts.requireCriticalPdf ?? process.env['INPUT_REQUIRE-CRITICAL-PDF-CLAUSES'], true);
  const scanPdf = parseBool(opts.scanPdf ?? process.env['INPUT_SCAN-PDF'], true);
  const scanHtml = parseBool(opts.scanHtml ?? process.env['INPUT_SCAN-HTML'], true);
  const sarifOut = opts.sarifOut ?? process.env['INPUT_SARIF-OUT'] ?? 'ada-wcag-report.sarif';
  const reportOut = opts.reportOut ?? process.env['INPUT_REPORT-OUT'] ?? 'ada-wcag-report.json';
  const failOnPolicy = parseBool(opts.failOnPolicy ?? process.env['INPUT_FAIL-ON-POLICY'], true);

  const kernel = new AccessTagWasmKernel();
  const pagesBefore = kernel.memoryPages();
  const excludeAbs = new Set([path.resolve(sarifOut), path.resolve(reportOut)]);
  const { pdfs: pdfFiles, htmls: htmlFiles } = collectFiles(targetPath, scanPdf, scanHtml, excludeAbs);

  const pdfResults = pdfFiles.map(({ abs, rel }) => {
    const res = inspectPdfFile(abs, rel, kernel);
    const critOk = !requireCriticalPdf || res.critical_ok;
    res.policy_pass = res.score >= minPdfScore && critOk;
    return res;
  });

  const htmlResults = htmlFiles.map(({ abs, rel }) => {
    const res = inspectHtmlFile(abs, rel);
    res.policy_pass = res.score >= minHtmlScore;
    return res;
  });

  const pagesAfter = kernel.memoryPages();
  const allScores = [...pdfResults.map((r) => r.score), ...htmlResults.map((r) => r.score)];
  const minScoreObserved = allScores.length > 0 ? Math.min(...allScores) : 100;
  const failingFiles = pdfResults.filter((r) => !r.policy_pass).length + htmlResults.filter((r) => !r.policy_pass).length;
  const decision = failingFiles === 0 ? 'PASS' : 'FAIL';

  const receiptCore = {
    kernel_sha256: kernel.sha256,
    policy: { minPdfScore, minHtmlScore, requireCriticalPdf },
    decision,
    pdfs: pdfResults.map((p) => ({ file: p.file, clause_mask: p.clause_mask, score: p.score, status: p.status, policy_pass: p.policy_pass })),
    htmls: htmlResults.map((h) => ({ file: h.file, score: h.score, status: h.status, findings: h.findings.map((f) => f.id), policy_pass: h.policy_pass })),
  };
  const receiptSha256 = computeReceiptSha256(receiptCore);

  const report = {
    ok: true,
    decision,
    files_scanned: pdfResults.length + htmlResults.length,
    pdf_count: pdfResults.length,
    html_count: htmlResults.length,
    failing_files: failingFiles,
    min_score_observed: minScoreObserved,
    policy: {
      min_pdf_score: minPdfScore,
      min_html_score: minHtmlScore,
      require_critical_pdf_clauses: requireCriticalPdf,
    },
    kernel: {
      file: 'wasm/accesstag_kernel.wasm',
      size_bytes: kernel.sizeBytes,
      sha256: kernel.sha256,
      imports: 0,
      idrc_section_bytes: kernel.idrcSectionBytes,
      memory_pages_before: pagesBefore,
      memory_pages_after: pagesAfter,
      totality: 'total',
    },
    receipt_sha256: receiptSha256,
    pdfs: pdfResults,
    htmls: htmlResults,
  };

  if (sarifOut) {
    writeJsonFile(sarifOut, buildSarif(pdfResults, htmlResults));
  }
  if (reportOut) {
    writeJsonFile(reportOut, report);
  }
  writeGitHubOutputs(report, sarifOut, reportOut);

  return { report, failOnPolicy };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { report, failOnPolicy } = runAudit();
    console.log(JSON.stringify({
      ok: report.ok,
      decision: report.decision,
      files_scanned: report.files_scanned,
      pdf_count: report.pdf_count,
      html_count: report.html_count,
      failing_files: report.failing_files,
      min_score_observed: report.min_score_observed,
      receipt_sha256: report.receipt_sha256,
      kernel_pages: `${report.kernel.memory_pages_before}->${report.kernel.memory_pages_after}`,
    }, null, 2));
    if (failOnPolicy && report.decision === 'FAIL') {
      process.exit(1);
    }
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    process.exit(1);
  }
}
