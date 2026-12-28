# ADA Title II, PDF/UA & WCAG 2.2 Formal CI Gate

Zero-dependency GitHub Action (`node24`) that audits repository **PDFs against ISO 14289-1 (PDF/UA-1)** and **HTML pages against WCAG 2.2 Level AA** ahead of DOJ **ADA Title II (`28 CFR Part 35`)** and **Revised Section 508** compliance deadlines.

Every PDF/UA policy verdict is computed inside a bundled **freestanding, 0-import Wasm64 Idris 2 formal kernel** (`wasm/accesstag_kernel.wasm`, `24,689 B`, `%default total`, QTT `0`-erased proofs `PdfUaProof` & `DeltaProof`, verified across all `1,024/1,024` clause bitmasks) — emitting **SARIF 2.1.0** for GitHub Code Scanning, a Markdown `GITHUB_STEP_SUMMARY`, and a deterministic **`receipt_sha256`** attestation.

## Quick Start

```yaml
name: ADA Title II & WCAG CI Gate
on: [push, pull_request]

jobs:
  accessibility-gate:
    runs-on: ubuntu-latest
    permissions:
      security-events: write
      contents: read
    steps:
      - uses: actions/checkout@v4
      - uses: NeuramanceHQ/ada-wcag-pdf-ci-gate@v1
        with:
          path: '.'
          min-pdf-score: '90'
          min-html-score: '85'
          require-critical-pdf-clauses: 'true'
          fail-on-policy: 'true'
      - uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: ada-wcag-report.sarif
```

## What It Checks

### 1. PDF/UA-1 (ISO 14289-1) — Formally Graded in Wasm64 (`accesstag_kernel.wasm`)
Evaluates all 10 structural PDF/UA clauses (including FlateDecode compressed streams):
- `/MarkInfo << /Marked true >>` (critical, weight 14)
- `/StructTreeRoot` logical structure tree (critical, weight 15)
- `/Lang` primary natural language (critical, weight 10)
- `/Title` + `/DisplayDocTitle true` (critical, weight 10)
- XMP `pdfuaid:part=1` metadata (weight 10)
- `/Outlines` navigation bookmarks for multi-page documents (weight 7)
- `/Figure` `/Alt` alternative text coverage (weight 12)
- Text layer presence vs untagged image-only scan (critical, weight 10)
- Embedded custom fonts `/FontFile[23]` (weight 6)
- `/Tabs /S` structure tab order (weight 6)

### 2. HTML Static WCAG 2.2 Level AA Checks
- `WCAG-3.1.1-html-lang`, `WCAG-2.4.2-page-title`, `WCAG-1.3.1-main-landmark`
- `WCAG-1.3.1-missing-h1`, `WCAG-1.3.1-multiple-h1`, `WCAG-1.3.1-skipped-heading-level`
- `WCAG-1.1.1-img-alt`, `WCAG-2.4.4-empty-link`, `WCAG-4.1.2-unlabeled-button`, `WCAG-3.3.2-unlabeled-input`

## Automated PDF/UA Remediation & VPAT 2.5 ACR

Need automated structural PDF/UA remediation with verified Before -> After formal Wasm64 score deltas and VPAT 2.5 Accessibility Conformance Reports? Visit **[accesstag.neuramance.com](https://accesstag.neuramance.com)** ($0.49/page, $299/mo unlimited Pro, or $2,500 500-page Compliance Sprint).

## Managed Cloud API (Pay-Per-Event, Zero Setup)

Need a hosted REST/MCP API without setting up CI runners? Run this exact `0`-import Idris 2 Wasm64 ADA WCAG 2.2 AA & ISO 14289-1 PDF/UA auditor on demand (`$0.004`/audit, SARIF 2.1.0 + SHA-256 receipts) via **[Neuramance Security/ADA Wasm64 API on Apify](https://apify.com/neuramance/domain-rdap-dns-whois-mcp)** (`mode: "ada_wcag_pdf_audit"`).
