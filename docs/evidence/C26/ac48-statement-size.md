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
