# CI timings

Wall clock is from run start to the last job's completion on GitHub-hosted `ubuntu-24.04` runners. "PR path" is the longest verification job, which is what a pull request waits for (publication never runs on pull requests). Append new rows; never edit earlier ones.

| Date | Run | Commit | Change | Full pipeline | Longest verification job | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-12-14 | 49344263055 | 2a7cd41 | pnpm-era baseline | 9m35s | 9m13s (integration shard 1) | Browser `--with-deps` install took 7m19s on that runner |
| 2026-12-14 | 49352251072 | 8a3be37 | All jobs on Bun | 6m22s | 4m37s (image) | Publisher spent 77s downloading the unused compatibility image |
| 2026-12-14 | 49356378025 | 41872c0 | Background infra and Chromium setup, five integration shards, PR-only cancellation, publisher downloads only the web bundle | 4m29s | 3m28s (image); every other job 2m03s or less | T035 took 95s, about 55s of it the container build; publisher 16s |
| 2026-12-14 | 49357540008 | e7ca162 | Container image built in the background during setup | 3m22s to the last verification job | 3m11s (image) | T035 95s to 17s; publisher hit a one-off HTTP 403 creating the release, next run published |
| 2026-12-14 | 49357853544 | f17a169 | Same layout, next main push | 4m18s after its queued wait (6m11s including the wait) | 3m56s (image) | Image job varies 3m11s to 3m56s with runner contention; packaging and upload add 25s to 38s that pull requests skip |
| 2026-12-14 | 49363244190 | fd0e8d1 | Publisher skips commits main has moved past; context-cursor fix | 4m21s | 4m01s (image) | The growing apps/ui build pushed the background image build to about 2m25s |
| 2026-12-14 | 49364469818 | 44b03f6 | Web and ui Angular builds run in parallel inside the image build | 3m25s of job time (5m20s including a queued wait behind the previous run) | 3m12s (image); every other job 1m57s or less | A pull request skips packaging and upload (29s), so its longest job is about 2m43s |
| 2026-12-15 | 49569715138 | 5e2cec9 | First Bun optimization baseline | 4m04s | 3m39s (image) | 100 integration files |
| 2026-12-15 | 49572496566 | c7b03d8 | Baseline with workflow templates | 6m40s | 6m13s (image) | Image waited 264s for Chromium |
| 2026-12-15 | 49574518375 | 6a871f6 | Production image dependencies, extracted browser bundle, seven integration shards | 3m15s | 2m53s (image) | Image waited 11s for Chromium. All 101 suites assigned once |
| 2026-12-15 | 49575285288 | 092a3b1 | Same optimization with reminder rules | 4m00s | 3m39s (image) | 102 integration files. See [step timings](evidence/T016/bun-hosted-20261215.md) |
| 2026-12-15 | 49576872634 | b7e39d7 | Strict TypeScript and full affected Angular UI tests | 4m50s | 4m22s (unit) | 102 integration suites. 2,290 additional UI tests made the unit job the slowest |
| 2026-12-15 | 49579219820 | 54af7f8 | Three read-only Angular UI shards | 3m19s | 2m56s (image) | UI jobs took 82, 97 and 79 s. All 15 jobs passed. |

## Bun optimization measurements, 2026-12-15

The [hosted stage ledger](evidence/T016/bun-hosted-20261215.md) lists every job and step. Compare the template baseline c7b03d8 with 6a871f6 for the image and sharding changes. Compare 092a3b1 with b7e39d7 for TypeScript and the added UI and fixture gates. The latter pair also contains reminder rules. All runs were pushes to main. No PR elapsed time was measured.

| Measure | Before | After |
| --- | ---: | ---: |
| Direct external names across 10 workspace manifests | 64 | 63 |
| Distinct locked package identities, including workspace entries | 1,135 | 1,134 |
| Lock resolution keys | 1,360 | 1,359 |
| First-party JS, MJS, CJS files | 40 | 0 |
| Fresh local frozen install, warm package cache | 2.51 s | 1.41 s |
| Hosted static job frozen install, no cache | 3 s | 2 s |
| Hosted static server build | 30 s | 20 s |
| Hosted static type checks and two production Angular builds | 59 s | 38 s |
| Hosted Bun and web unit testing | 14 s | 17 s |
| Hosted UI test step | Absent | 203 s |
| Hosted full CI including publication | 400 s | 290 s |
| Compatibility image, local arm64 bytes | 3,618,671,334 | 2,178,461,169 |
| API startup through readiness | 758 ms | 703 ms |
| API RSS after requests | 411,184 KiB | 411,984 KiB |
| Liveness requests per second | 7,510 | 9,407 |
| Liveness p50 / p95 / p99 | 0.329 / 1.323 / 1.772 ms | 0.260 / 1.168 / 1.793 ms |
| BullMQ round trip p50 / p95 / p99 | 0.549 / 1.221 / 2.824 ms | 0.494 / 0.753 / 0.962 ms |

Hosted columns compare c7b03d8 to b7e39d7. The baseline typecheck step also repeated the server build. The earlier 5e2cec9 run took 244 seconds. The 400 to 195 second drop after the first change exceeded 50% once, driven in part by a 264 to 11 second drop in waiting for Chromium. Adding 2,290 UI tests then made the unit job the slowest at 262 seconds. Partitioning the same UI suite brought the full run to 199 seconds, with a 176-second longest job. That is 50.25% faster than the slow 400-second run and 18.4% faster than the 244-second run. The eight-minute full target held across these runs. The three-minute PR and sustained 50% targets remain unproven.

The first local image and runtime sample used 5e2cec9, the final sample used the b7e39d7 tree. The fresh install comparison used c7b03d8 and the converted tooling before the reminder-rule update. These are observations on macOS arm64 under variable load. An interleaved local build and test comparison was inconclusive. A repeat of the original NestJS shell hook timed out at five seconds during concurrent container and browser tests. All three original shell tests passed on isolated rerun in 1.31 s. The two incoming workflow features, cache warmth, image downloads and overlapping local tests confound comparisons. RSS and API p99 rose slightly. No application hot path was changed and these data establish no causal runtime improvement.

Reproduce with Bun 1.5.0, synthetic loopback services, a migrated local database, provisioned roles, a compiled server and a POSIX host with ps. Run bun --bun run benchmark:runtime from the root. Each of three API processes serves ten warmups and 160 successful health requests at concurrency four. Report the median of the three per-process measurements and nearest-rank percentiles. The BullMQ probe waits for the result of each synthetic addition in a dedicated random queue, discarding five warmups and timing 100 jobs. This does not measure authenticated financial queries, production imports or document rendering.

### Additional native API probes

Three sets of 60 SHA-256 hashes of the 1,107,557-byte v1 workbook took 22, 23 and 23 ms with createHash and 22, 23 and 22 ms with Bun.CryptoHasher. Each digest matched. Warm readFileSync and Bun.file().bytes() took 8/6/5 and 8/8/5 ms respectively for 60 reads per set. No consistent advantage justified a change to document integrity or storage paths. Bun.Glob improved median discovery time over 500 scans from 108 to 93 ms for the same 52 initial unit files. Integration isolation remains one process per suite.

### Compatibility decisions

- Keep Bun 1.5.0, the stable release checked against the upstream [Bun release](https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0). Bun runs install, workspace scripts, TypeScript tooling, builds and application processes. No direct tsx, ts-node, Node executable, npm, Yarn or pnpm package remains. Node 26.15.0 is the Playwright 1.58.2 CLI fallback for its TypeScript module-loader hooks. Retest configuration discovery and all live journeys before retiring it. Node-compatible modules and type declarations remain intentional.
- The Docker runtime needs Chromium, sandbox support, fonts, Fastify plugins, worker entry points and generated Prisma code. Keep tsc project references and metadata emission, Angular production optimization and the existing dependency injection checks. A standalone executable or a second bundler would need to package and verify those assets and dynamic entry points. There is no measured benefit to justify that risk.
- Preserve database pooling and Prisma transaction ownership, BullMQ retry and lease semantics, streaming backpressure, existing dotenv override paths, cryptographic signatures and document digests. Native SQL, Redis, alternative compression, hash and stream implementations need differential and workload evidence before replacement. Raw DEFLATE level 8 is specific to the v1 synthetic ZIP corpus. Every original byte is now checked in CI.
- Frozen clean installations remain mandatory in each verification job. T016 forbids dependency cache restores. BuildKit mounts are confined to image builds. Parallel stages and per-job reuse avoid passing writable dependencies between runners. The web archive comes from the tested image. PR supersession cancels only PR runs. Publication remains a separate least-privilege job.

## 2026-12-15 · T035 build reuse and integration inventory

Baseline fab4aa11fad2a246f9309136742a89fc0c072090, [run 49640983918](https://github.com/nirzaf/AuditSphereJS/actions/runs/49640983918). Image took 184 s, shards 2 and 4 took 189 and 166 s. In six earlier pushes ending at 49638783621, summed Bun file durations were higher on shard 2 in five runs. Three proposal suites moved to shard 4. Four previously omitted files now cover practice rates, rate APIs, session revocation and PDF inspection in the regular gate. All 107 suites retain fresh processes. T035 now overlaps its host tests with the existing image build and consumes both background results once.

On macOS arm64 with Bun 1.4.5 the staged snapshot passed frozen installation, verify:affected (296 Bun tests and both Angular builds), lint, contracts:check, verify-ci-workflow and bun audit (992 packages, no findings). The four suites passed 13 tests directly. An unlisted integration probe failed inventory validation. Injected Chromium and image failures propagated 43 and 47 respectively, with the latter after real PDF, document and seccomp checks. Standalone T035 retains its own builds. No runtime, dependency, schema or contract changes. Revert the CI scheduling changes independently of the expanded inventory if hosted results regress. No PR timing or production workload claim.

## 2026-12-16 · Practice integration scheduling

[Baseline 49675898217](https://github.com/nirzaf/AuditSphereJS/actions/runs/49675898217) at f00ab168b18cbb40a9519d03ec06be2bfda0880f passed all 15 jobs in 210 seconds. The longest job was integration 7 at 180 seconds. The main push does not measure PR latency.

Summed Bun file durations in seconds from each integration step, excluding setup. The last column models the longer of shards 4 and 5 if the two practice receipt and trial balance suites move from 4 to 5 with unchanged file times. Other jobs may still dominate.

| Run | 4 | 5 | Moved | Estimated longer shard |
| --- | ---: | ---: | ---: | ---: |
| 49669073796 | 133.00 | 72.27 | 12.97 | 120.03 |
| 49670497529 | 127.23 | 113.96 | 12.54 | 126.50 |
| 49672270137 | 126.95 | 74.26 | 14.13 | 112.82 |
| 49674347525 | 130.92 | 86.82 | 13.29 | 117.63 |
| 49675898217 | 124.48 | 74.95 | 11.53 | 112.95 |

Bun 1.4.5 on macOS arm64 passed both moved suites in isolated processes with disposable PostgreSQL (7.56 and 6.14 seconds). The workflow inventory check passed. No dependency, database, application, permission or runner changes. Roll back by moving only these two entries back to shard 4.

### Hosted follow-up on 2026-12-16

Measured GitHub job durations including setup. The longer of integration jobs 4 and 5 fell from 174 s (174/126) to 153 s (130/153) on [180ef13](https://github.com/nirzaf/AuditSphereJS/actions/runs/49677200192). Overall elapsed time increased from 210 to 265 s. [e455885](https://github.com/nirzaf/AuditSphereJS/actions/runs/49682885807) subsequently passed in 245 s with 187/139 s for those jobs and a 215 s image job. These main pushes met the eight-minute target. They provide no evidence of a sustained 50% gain or three-minute pull request latency. The later sample includes additional consolidation work.
