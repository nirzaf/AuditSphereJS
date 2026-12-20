# OPS-02 · Local receivables workload sample, 20 December 2026

Base `56687cc2`, pinned Bun 1.5.0, PostgreSQL 18.6 in a disposable local Docker container on macOS arm64. The existing AC-41 test adds 4,000 small positive QAR invoices in one client/currency and 12,000 synthetic payment-terms revisions. Three ordered reads at the same historical cutoff check all new results, existing ledger-reconciled rows and separate currency totals. Later rejected and not-yet-reviewed terms do not replace the last effective approved due date.

The SQL, date rule, orders, supported limits, grants, output shape and exact decimal calculations are unchanged. The application reads the ordered terms rows once instead of rescanning them for every invoice, and accumulates subtotal groups without copying that group's prior rows each time.

| Application service duration per read | Read 1 | Read 2 | Read 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Baseline, build from `56687cc2` | 369 ms | 377 ms | 224 ms | 369 ms |
| Linear scan and subtotal accumulation | 68 ms | 48 ms | 46 ms | 48 ms |

Timed immediately around the complete receivables service call, including its database reads and scope checks, before verifying its returned rows. Each variant used the same fixture definition in a new database. These are three sequential observations per variant, not a claim about independent requests, cold caches, network latency or the whole accounting stack. Both variants matched the same prior-date invoice decisions and currency subtotals. The regression verifies the values and logs the timings without a machine-dependent pass threshold.

This covers a bounded report read on one local machine. It does not measure p95, a shared load, network/browser time, production database performance, hosting resources or an agreed staging target. OPS-02 and AC-48 remain partial; no release or provider changes.
