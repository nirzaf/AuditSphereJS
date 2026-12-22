# AC-48 statement export size and integrity, 2026-12-20

Base 008c008d, Bun 1.5.0, macOS arm64, 12 logical CPUs and 24 GiB RAM. Run `bun scripts/run-bun-tests.ts --integration packages/server/tests/pdf-renderer.integration.ts`. Three consecutive fresh processes ran the complete renderer suite in its existing order. The first four tests exercise smaller documents before the large case.

The 296,882-byte synthetic draft uses four financial statements and a supporting schedule. Each has 500 uniquely labelled lines, the maximum per statement. Each current amount is 1234.500000 and each comparative is -1235.500000. The test checks the whole-unit presentation of both half-even cases, ordered labels, file digests and output sizes. It reads all PDF pages with PDF.js, the Word document XML from the ZIP and every statement row through ExcelJS. All three renderers reject a 501st row even with a matching source hash.

| Output | Bytes | Verified extent |
| --- | ---: | --- |
| PDF | 2,972,916 | 67 pages, 2,500 lines |
| DOCX | 21,428 | 2,500 lines |
| XLSX | 42,140 | 5 statement sheets, 2,500 lines |

Combined sequential rendering took 344, 345 and 345 ms. Timings start immediately before the PDF renderer and stop after the workbook renderer returns. The measurement excludes fixture generation, output read-back, queue delay, persistence, network and browser download. The rows are repetitive and compress well. This does not establish capacity for arbitrary note schedules or production documents.

The local renderers enforce the snapshot, row and file limits. The separate period intake suite exercises simultaneous downloads and single publication on its own fixture. The large case does not prove cancellation, visible progress, or end-to-end queued delivery at this size. Keep OPS-02 and AC-48 partial.

## 2026-12-22 · Match each visible row to both reporting periods

The previous large fixture checked every label and the total frequency of two repeated display amounts. That could not detect swapped rows, blank versus zero amounts, or a current value in the comparative column. The strengthened fixture on `00dddf98` uses distinct half-unit values and includes 228 explicit zero amounts and 193 missing comparatives. It checks **each** label with its ordered current and comparative amounts in all 2,500 rows: text on all 67 PDF pages, individual Word table cells, and typed Excel cells. An explicit zero is a dash in PDF and Word and a numeric zero with display formatting in Excel. Missing comparatives stay `Not available`. The existing 501st-row refusals are unchanged.

This exercises the pinned original [whole-unit presentation policy](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/FinancialStatementPresentation.cs#L6-L17) and [typed spreadsheet amount cell](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/FinancialStatementPresentationRenderer.cs#L677-L686). This is a local content-integrity check, not a signing, approved statement delivery, or production workload rehearsal. AC-48 and OPS-02 stay partial until the agreed staging workload and operational evidence are verified.

## 2026-12-22 · Wide whole-unit amounts in spreadsheet readers

On base `0c717698`, two focused renderer tests (Bun 1.5.0, pinned local Chromium, ExcelJS 4.4.0) passed in 1.79 seconds. Both PDF text and DOCX cells retained the exact displayed current and comparative amounts, `9,007,199,254,740,993` and `(9,007,199,254,740,993)`. The XLSX worksheet XML also contained exact signed integers. Opening those numeric cells with ExcelJS returned `9007199254740992` and `-9007199254740992` instead. The signed 15-digit controls (`±999999999999999`) round-tripped exactly.

The [pinned .NET export](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Accounting/FinancialStatementPresentationRenderer.cs#L677-L686) likewise serializes rounded whole-unit amounts into numeric XLSX cells. That source was read, not run. [Microsoft documents a 15-digit numeric precision limit in Excel](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits); the test used ExcelJS, not desktop Excel, and does not predict its exact displayed value. A correct amount in worksheet XML is not proof that a spreadsheet reader preserves it for calculations.

For whole-unit review outside the numeric range, the tested PDF and DOCX displays retain the digits; they do not substitute for source decimals. If wider spreadsheet amounts are required, define and verify a new versioned export that preserves them as exact text, clearly distinguishes nonnumeric cells, keeps existing artifacts and approvals valid, and documents formula behavior. Neither the renderer nor retained artifacts changed. AC-48 and OPS-02 still need their staging evidence.

```sh
bun test --tsconfig-override=tsconfig.tests.json --max-concurrency=1 \
  --test-name-pattern='wide statement amounts|large statement exports preserve all rows' \
  ./packages/server/tests/pdf-renderer.integration.ts
```

## 2026-12-22 · Spreadsheet precision during review

On base `ac6b283c`, the two renderer tests above reproduced the ExcelJS discrepancy. The Angular review now identifies the first statement or note amount whose whole-unit display exceeds 15 digits, including comparative values and rounding carry. The selected snapshot is checked independently. Saved and reviewed download lists provide general guidance because a live draft cannot establish another revision's amounts. No workbook, hash, approval, API or migration changed. Reverting the UI change removes the advice without affecting stored files.

- Bun 1.5.0, `bun --bun run test:ui --include=apps/ui/src/app/features/accounting/presentation.spec.ts --include=apps/ui/src/app/features/accounting/native-presentation-export.spec.ts` passed 14 tests before and 16 after. The first added fixture failed Angular compilation with an unknown HTTP body type. Using the inferred payload type fixed it. Both renderer tests passed again in 5.66 s.
- `RUN_PRESENTATION_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 81.15 s with disposable PostgreSQL, the local reference UI and pinned Node 26.15.0 for Playwright. Five Chromium journeys passed. Position table screenshots matched at 390 and 1440 pixels. After comparison, a single intercepted draft response supplied a synthetic negative 16-digit amount. The Excel button described the warning and a real refresh cleared it. Saved files, content review, promotion and queue checks used the original fixture.
- Lint, verify:affected (both Angular builds and 629 Bun tests), contracts:check, traceability and CI workflow verification passed. Desktop Excel, a new spreadsheet format and staging workload acceptance remain outside this check.
