# AC-48 intake measurements, 2026-12-20

**Proposed single-file sizes were refused.** The small workloads establish that each synthetic format parses. The proposed workloads hit admission limits before the five-minute performance budget could be evaluated. This is a local parser measurement only.

Run `bun scripts/parity/intake-envelope.ts` after frozen installation and server build. The diagnostic writes JSON and exits 1 if any sample is refused, returns fewer rows than requested or exceeds 300 seconds. An unexpected parser error propagates. Run `bun test tests/intake-envelope.test.ts` for the measurement regression tests.

Base `78df8e48`, Bun 1.5.0, macOS arm64, 12 logical CPUs, 24 GiB RAM. Three fresh processes used the listed order with no warm-up. The table reports median elapsed milliseconds from the parser call through counting returned rows or receiving a refusal. Generation and UTF-8 encoding were excluded. One synthetic period, alternating exact positive and negative 1.000001 amounts, unique account codes and ten lines per GL journal. All three processes exited 1 and agreed on every accepted count and reason.

| Profile | Requested rows | Bytes | Accepted rows | Median ms | Result |
| --- | ---: | ---: | ---: | ---: | --- |
| Workbook CSV | 50,000 | 1,525,024 | 50,000 | 53.389 | Parsed |
| Workbook CSV | 100,000 | 3,050,024 | 0 | 78.040 | 50,000-row limit |
| Period TB | 20,000 | 830,081 | 20,000 | 58.492 | Parsed |
| Period TB | 100,000 | 4,150,081 | 0 | 90.237 | 20,000 rows per period |
| Interactive GL | 5,000 | 471,859 | 5,000 | 27.045 | Parsed |
| Interactive GL | 5,002 | 472,049 | 0 | 17.388 | 5,000-row limit |
| Interactive GL | 250,000 | 24,916,859 | 0 | 0.074 | 10,000,000-byte limit |

No parser, worker, upload or security limits changed. Confirm the proposed envelope with the owner. Larger workloads require an approved import path with whole-source reconciliation, stable digests, retry safety and bounded resource use. Separately measure persistence, queue processing, mixed sessions, reports, browser latency and alert delivery in staging. These measurements do not certify any of those stages.
