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

## 2026-12-21 multi-period persistence and retry

**One 100,000-row CSV passed locally across five distinct annual reporting periods.** The single-period trial balance, workbook and ledger refusals above still apply. No admission limit changed. This workload uses five annual trial balances for one client and engagement. Never divide a single accounting period into fictitious periods to fit a limit.

At base `52ef3b22` on macOS arm64, 12 logical CPUs, 24 GiB RAM, Bun 1.5.0 and isolated PostgreSQL 18.6, run after building the server with Docker available.

```sh
RUN_LARGE_PERIOD_INTAKE=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The fixture creates five reporting periods (2041–2045) and submits one 4,450,081-byte CSV through the signed-in multipart endpoint. Each period has 20,000 accounts, alternating positive and negative amounts equal in magnitude to the year plus 0.000001 QAR. A separate trial with seven decimal places on the last row returned the precision error for row 20,000 in 2045. Import returned 400 and the engagement's dataset count stayed unchanged.

| Corrected file | Preview ms | Import ms | Validation ms | Through validation ms | Retry ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial run before adding the error case | 262 | 6,243 | 155 | 6,659 | 309 |
| Full run including the preceding error case | 249 | 6,248 | 140 | 6,636 | 302 |

Intervals are rounded up separately. Totals start before preview and include import and the direct validation worker call, excluding fixture generation, the preceding refusal, human review time, retry and subsequent SQL assertions. Local validation ran immediately with no scheduling delay. Both measurements were below the proposed five-minute target for this file.

The retry reused the review and file bytes after validation. Each of the five sealed datasets retained the original file hash, a matching canonical CSV hash, the same dataset and operation IDs, one seal audit event and no independent source decision. No new validation work remained. PostgreSQL checks compared every account code, source line, entity, currency and signed amount, with exact zero net per period. Technical validation does not authorize a reporting source.

The default CI fixture uses ten rows per year and the same assertions. The standalone `bun scripts/parity/intake-envelope.ts` diagnostic still exited 1 for the unsupported sizes. A 100,000-row single-period file and 250,000-row GL file remain outside the measured passing profile. Peak memory, cancellation during import and staging workloads remain unverified here. D08 scope still needs owner agreement.
