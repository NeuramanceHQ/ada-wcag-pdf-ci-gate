# ADA WCAG PDF CI Gate

Zero-dependency GitHub Action (`node24`) for automated CI **structural pre-checks** of repository PDFs (10 object-graph properties derived from ISO 14289-1 / PDF/UA-1) and static HTML pages (10 machine-checkable WCAG 2.2 rules).

PDF clause scoring over the extracted 10-clause bitmask is computed inside a bundled freestanding, 0-import zero-GMP `0BSD` Wasm64 Idris 2 kernel (`wasm/accesstag_kernel.wasm`, `66,245 B`, `idris-llvm f78178b2`, `%default total`, verified across all `1,024/1,024` bitmasks), emitting **SARIF 2.1.0** for GitHub Code Scanning, a Markdown `GITHUB_STEP_SUMMARY`, and a deterministic **`receipt_sha256`** hash of the report payload.

> **Scope:** Automated structural pre-check only. Passing these checks does **not** constitute legal ADA Title II / Section 508 compliance attestation and does **not** replace full `veraPDF` validation, full WCAG conformance audits, or manual keyboard and screen-reader testing.

## Quick Start

```yaml
name: ADA WCAG PDF CI Gate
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

### 1. PDF/UA-1 Structural Object-Graph Pre-Checks (10 Clauses, Graded in Wasm64)
Parses PDF indirect objects, dictionaries, arrays, object streams (`/ObjStm`), and FlateDecode content/metadata streams while ignoring `%` comments and rejecting malformed PDFs (missing `%PDF-`, missing `%%EOF`, zero valid indirect objects, or unterminated objects/streams):
- Catalog `/MarkInfo << /Marked true >>` (critical, weight 14)
- Catalog `/StructTreeRoot` resolving to a structure root dictionary (critical, weight 15)
- Catalog `/Lang` BCP 47 primary language string (critical, weight 10)
- Document `/Title` (Info dict, Catalog, or Catalog `/Metadata` `dc:title`) and Catalog `/ViewerPreferences << /DisplayDocTitle true >>` (critical, weight 10)
- Catalog `/Metadata` XMP stream declaring `pdfuaid:part=1` or `2` (weight 10)
- Catalog `/Outlines` navigation bookmarks for multi-page documents (weight 7)
- Per-element `/Alt` (or `/ActualText`) on every `/Figure` structure element (weight 12)
- Searchable text operators (`BT ... Tj/TJ ... ET`) in resolved Page `/Contents` streams or `/ActualText` (critical, weight 10)
- Per-font embedding verification (`/FontDescriptor` -> `/FontFile`, `/FontFile2`, or `/FontFile3` stream) for every non-Standard-14 font (weight 6)
- `/Tabs /S` on every Page dictionary (weight 6)

### 2. Static HTML WCAG 2.2 Pre-Checks (10 Rules, Parsed Tag Attributes)
- `WCAG-3.1.1-html-lang`, `WCAG-2.4.2-page-title`, `WCAG-1.3.1-main-landmark`
- `WCAG-1.3.1-missing-h1`, `WCAG-1.3.1-multiple-h1`, `WCAG-1.3.1-skipped-heading-level`
- `WCAG-1.1.1-img-alt`, `WCAG-2.4.4-empty-link`, `WCAG-4.1.2-unlabeled-button`, `WCAG-3.3.2-unlabeled-input`

## Optional Hosted PDF Remediation

- **$19 30-Day Instant Pass (Stripe — one-time, zero auto-renewal):** [accesstag.neuramance.com/go/pass](https://accesstag.neuramance.com/go/pass)
- **$19 9-in-1 All-Access Pass (unlocks AccessTag + all 9 Neuramance APIs/MCP & 14 OpenVSX extensions):** [verify.neuramance.com/go/pass](https://verify.neuramance.com/go/pass) ([Whop](https://verify.neuramance.com/go/all-access))
- **Hosted PDF/UA Remediation & ADA Title II Compliance Portal:** [accesstag.neuramance.com](https://accesstag.neuramance.com)
