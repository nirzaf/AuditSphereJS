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

## 2026-12-21 assessment browser timings

At base 0af66ec6, run the following after the production builds. Set AUDITSPHERE_NODE_BIN to the pinned Node 26.15.0 executable for Playwright. Each invocation creates an isolated PostgreSQL 18.6 database. The test uses locally served production Angular assets and live loopback API responses.

```sh
for sample in 1 2 3 4 5; do
  RUN_EVIDENCE_BROWSER=1 MEASURE_ASSESSMENT_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/client-acceptance-ui.integration.ts || exit 1
done
```

Five sequential Chromium sessions each exercised four answer changes on the same synthetic assessment within that run. The questionnaire had already loaded and the evidence workflow had completed. CE-071 changed to Yes then No, followed by CE-005 changing to No then Yes. The consolidated assessment changed to red, green, amber and green in order. Before saving, the expected new outcome had to be absent. The write timer started before clicking Save response. It included the HTTP 204, the recorded answer and the visible new outcome. The read timer started before a full reload and included a fresh assessment GET returning 200, the visible outcome and the recorded answer. Both include Playwright waits. The test used the same host resources as the original sample, macOS 27.3 arm64, Bun 1.5.0 and one browser worker. Login, answer selection, evidence uploads and screen captures were outside these intervals.

| Run | Save through changed outcome (ms) | Reload through persisted result (ms) | Separate HTTP burst p95 read / write (ms) |
| --- | --- | --- | --- |
| 1 | 158, 168, 170, 158 | 100, 108, 107, 98 | 52 / 73 |
| 2 | 156, 166, 175, 147 | 96, 109, 100, 107 | 52 / 71 |
| 3 | 146, 159, 172, 168 | 103, 99, 95, 110 | 46 / 71 |
| 4 | 170, 173, 177, 163 | 102, 105, 109, 90 | 50 / 73 |
| 5 | 178, 159, 179, 163 | 106, 101, 99, 110 | 52 / 73 |

Across 20 observations per action, nearest ranks 10, 19 and 20 gave p50/p95/p99 of **166/178/179 ms for saves** and **102/110/110 ms for reloads**, rounded up to milliseconds. The p99 here is just the sample maximum. Both local p95 values met the proposed targets. Each run also completed the separate 45-session HTTP workload and 25 access denials described above. The browser sessions ran one at a time before those bursts. These timings cannot establish sustained concurrency, provider latency or production capacity. Staging and D08 remain open.

## 2026-12-23 paced session workload

Run after the production builds with Docker available.

```sh
RUN_SUSTAINED_SESSIONS=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/client-acceptance-ui.integration.ts
```

At base c7106a6, macOS arm64, 12 logical CPUs, 24 GiB RAM, Bun 1.5.0,
Docker 12 CPUs and 12,599,218,176 bytes, disposable PostgreSQL 18.6.
The same 25 staff and 20 portal sessions above run four cycles on one
listener. Each of 12 waves starts 45 concurrent actors. A 22-second delay
between waves keeps the single loopback IP within the existing per-minute
limits. There are 242 seconds of intentional idle time. This is repeated
interactive activity, not 45 continually outstanding requests.

Each cycle uses a distinct review area. The test checks the requested
review is pending before clearance and cleared afterward, verifies the
updated answer evidence and revision, checks uploaded PDF hashes, and
validates portal identities and branding. Across the four cycles there
are 220 questionnaire reads, 160 portal identity reads, 80 branding reads,
40 answer changes, 20 uploads, 20 specialist requests and 20 clearances.
A further 25 cross-client requests must return 403 with scope.denied.

HTTP client times include consuming the response body. For server times
match the final 585 Fastify request and response pairs by request ID,
exclude the final 25 denials and group responseTime by method. Check 460
GET and 100 POST results with 480 HTTP 200 and 80 HTTP 204 responses in
total. Use nearest ranks and round up milliseconds for both measurements.

| Final run | Count | Client p50/p95/p99 ms | Server p50/p95/p99 ms |
| --- | ---: | --- | --- |
| Reads | 460 | 49 / 68 / 77 | 45 / 63 / 71 |
| Writes | 100 | 48 / 96 / 102 | 44 / 90 / 95 |

The 242,839 ms workload met the proposed local p95 targets. An earlier
trial with concurrent build checks took 242,831 ms and measured client p95
64/93 ms and server p95 58/91 ms. The initial Bun.sleep call failed test
type checking. The final run uses node:timers/promises under Bun.

Lint and verify:affected passed with 645 unit tests. A separate default
burst with RUN_EVIDENCE_BROWSER=1 and MEASURE_ASSESSMENT_BROWSER=1
passed the Chromium scenario and measured saves of 157/149/170/181 ms
and reloads of 93/95/90/91 ms. Those four observations preceded the
burst. Browser actions were not timed under concurrent load.

No production limits changed. Omit RUN_SUSTAINED_SESSIONS to run the
default three waves. Staging, approved client mix, larger files, concurrent
report work, external alerts and owner agreement remain open.
