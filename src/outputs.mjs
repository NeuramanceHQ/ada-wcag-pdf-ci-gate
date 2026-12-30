import { createHash } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';

export function buildSarif(pdfResults, htmlResults) {
  const rulesMap = new Map();
  const results = [];

  for (const pdf of pdfResults) {
    for (const clause of pdf.failed_clauses) {
      if (!rulesMap.has(clause.id)) {
        rulesMap.set(clause.id, {
          id: clause.id,
          shortDescription: { text: `${clause.standard}: ${clause.id}` },
          fullDescription: { text: clause.message },
          defaultConfiguration: { level: clause.critical ? 'error' : 'warning' },
          properties: { tags: ['accessibility', 'pdf-ua', 'ada-title-ii', clause.standard] },
        });
      }
      results.push({
        ruleId: clause.id,
        level: clause.critical ? 'error' : 'warning',
        message: { text: `${clause.message} (PDF/UA score: ${pdf.score}/100, clause_mask: ${pdf.clause_mask})` },
        locations: [{ physicalLocation: { artifactLocation: { uri: pdf.file } } }],
      });
    }
  }

  for (const html of htmlResults) {
    for (const f of html.findings) {
      if (!rulesMap.has(f.id)) {
        rulesMap.set(f.id, {
          id: f.id,
          shortDescription: { text: `${f.standard}: ${f.id}` },
          fullDescription: { text: f.message },
          defaultConfiguration: { level: f.severity },
          properties: { tags: ['accessibility', 'wcag-2.2', 'ada-title-ii', f.standard] },
        });
      }
      results.push({
        ruleId: f.id,
        level: f.severity,
        message: { text: `${f.message} (WCAG score: ${html.score}/100)` },
        locations: [{ physicalLocation: { artifactLocation: { uri: html.file } } }],
      });
    }
  }

  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: {
          driver: {
            name: 'Neuramance ADA Title II & PDF/UA Formal CI Gate',
            informationUri: 'https://accesstag.neuramance.com',
            version: '1.0.0',
            rules: [...rulesMap.values()],
          },
        },
        results,
      },
    ],
  };
}

export function computeReceiptSha256(summaryCore) {
  const canonical = JSON.stringify(summaryCore);
  return createHash('sha256').update(canonical, 'utf-8').digest('hex');
}

export function buildMarkdownSummary(report) {
  const lines = [
    `## ADA Title II, PDF/UA & WCAG 2.2 Formal CI Gate — ${report.decision}`,
    '',
    `- **Files Scanned:** ${report.files_scanned} (${report.pdf_count} PDF, ${report.html_count} HTML)`,
    `- **Failing Files:** ${report.failing_files}`,
    `- **Lowest Score Observed:** ${report.min_score_observed}/100`,
    `- **Formal Wasm64 Kernel:** \`accesstag_kernel.wasm\` (${report.kernel.size_bytes} B, \`imports: 0\`, \`totality: total\`, SHA-256 \`${report.kernel.sha256.slice(0, 16)}...\`)`,
    `- **Report Receipt SHA-256:** \`${report.receipt_sha256}\``,
    '',
  ];

  if (report.files_scanned > 0) {
    lines.push('| File | Type | Score | Policy | Details |');
    lines.push('| --- | --- | ---: | --- | --- |');
    for (const p of report.pdfs) {
      const detail = p.failed_clauses.length
        ? p.failed_clauses.map((c) => c.id).slice(0, 4).join(', ')
        : 'All 10 checked ISO 14289-1 structural clauses passed';
      lines.push(`| \`${p.file}\` | PDF/UA | ${p.score}/100 | ${p.policy_pass ? 'PASS' : 'FAIL'} (${p.status}) | ${detail} |`);
    }
    for (const h of report.htmls) {
      const detail = h.findings.length
        ? h.findings.map((f) => f.id).slice(0, 4).join(', ')
        : 'All static WCAG 2.2 checks passed';
      lines.push(`| \`${h.file}\` | HTML | ${h.score}/100 | ${h.policy_pass ? 'PASS' : 'FAIL'} (${h.status}) | ${detail} |`);
    }
    lines.push('');
  }

  if (report.failing_files > 0) {
    lines.push('### Automated PDF/UA Remediation & VPAT 2.5 ACR');
    lines.push('Fix failing PDFs automatically (`/MarkInfo`, `/StructTreeRoot`, `/Lang`, `/Title`, `pdfuaid:part=1` XMP, `/Outlines`, `/Tabs /S`) with verified Before -> After formal Wasm64 score deltas at **[accesstag.neuramance.com](https://accesstag.neuramance.com)** ($0.49/page, $299/mo unlimited Pro, or $2,500 500-page Compliance Sprint).');
    lines.push('');
  }
  return lines.join('\n');
}

export function writeGitHubOutputs(report, sarifPath, reportPath) {
  const outFile = process.env.GITHUB_OUTPUT;
  if (outFile) {
    const pairs = {
      decision: report.decision,
      'files-scanned': String(report.files_scanned),
      'pdf-count': String(report.pdf_count),
      'html-count': String(report.html_count),
      'failing-files': String(report.failing_files),
      'min-score-observed': String(report.min_score_observed),
      'receipt-sha256': report.receipt_sha256,
      'sarif-path': sarifPath,
      'report-path': reportPath,
    };
    const body = Object.entries(pairs).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
    appendFileSync(outFile, body, 'utf-8');
  }
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    appendFileSync(summaryFile, buildMarkdownSummary(report), 'utf-8');
  }
}

export function writeJsonFile(filePath, obj) {
  writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf-8');
}
