# AC-48 concurrent HTTP sample, 2026-12-20

Base 4fd65c94, Bun 1.5.0 on macOS arm64 with 12 logical CPUs and 24 GiB RAM. Docker reported 12 CPUs and 12,599,218,176 bytes of memory. Each run used a fresh PostgreSQL 18.6 container. Run `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-acceptance-ui.integration.ts`. The existing integration shard runs this by default.

The test adds 20 synthetic clients and engagements, 20 portal users, 20 preparers and five reviewers to the acceptance fixture. Sessions are pre-established. The listener uses the application security configuration and the existing per-IP limits. The first trial incorrectly marked the portal sessions as rotated while leaving the underlying users subject to first-password reset. Branding correctly returned 401. The measured fixture sets both records consistently.

Three waves each launch 45 clients in parallel. Reviewers perform an additional write after reading the pending specialist request. The workload includes 55 questionnaire reads, 40 portal identity reads, 20 portal branding reads, ten answer edits, five small synthetic PDF uploads, five specialist requests and five independent clearances. The test checks saved answers, upload hashes, cleared reviews and portal identity. It checks 25 denied cross-client reads separately after timing.

| Run | Reads p50 / p95 / p99 (ms) | Writes p50 / p95 / p99 (ms) | Three waves (ms) |
| --- | --- | --- | ---: |
| 1 | 34 / 48 / 48 | 29 / 71 / 71 | 151 |
| 2 | 34 / 53 / 54 | 30 / 72 / 73 | 153 |
| 3 | 35 / 47 / 48 | 29 / 72 / 73 | 153 |

Nearest-rank percentiles rounded up, from request invocation to response body consumption over loopback. Each run has 115 reads and 25 writes. Wave timing includes assertions and upload persistence checks. The measurements meet the proposed two-second read and three-second write p95 limits for this sample. CI reports the timing outcome separately from correctness assertions because operating targets still require D08 agreement.

This short burst excludes login, browser rendering, sustained concurrency, production data volumes, provider traffic and concurrent report generation. Staging still needs representative clients, server and browser timings, alert delivery and approved workload limits. See [intake refusals](ac48-intake-envelope.md) for the separate import-size gap.

Additional checks passed with lint, verify:affected (569 tests), traceability and workflow inventory. Running the same suite with RUN_EVIDENCE_BROWSER=1 and pinned Node 26.15.0 for Playwright passed the single-browser evidence deferral and subsequent registration attachment scenario. This was separate from the measured HTTP bursts.
