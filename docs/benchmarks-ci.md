# CI timings

Wall clock is from run start to the last job's completion on GitHub-hosted `ubuntu-24.04` runners. "PR path" is the longest verification job, which is what a pull request waits for (publication never runs on pull requests). Append new rows; never edit earlier ones.

| Date | Run | Commit | Change | Full pipeline | Longest verification job | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-12-14 | 49344263055 | 2a7cd41 | pnpm-era baseline | 9m35s | 9m13s (integration shard 1) | Browser `--with-deps` install took 7m19s on that runner |
| 2026-12-14 | 49352251072 | 8a3be37 | All jobs on Bun | 6m22s | 4m37s (image) | Publisher spent 77s downloading the unused compatibility image |
| 2026-12-14 | 49356378025 | 41872c0 | Background infra and Chromium setup, five integration shards, PR-only cancellation, publisher downloads only the web bundle | 4m29s | 3m28s (image); every other job 2m03s or less | T035 took 95s, about 55s of it the container build; publisher 16s |
| 2026-12-14 | 49357540008 | e7ca162 | Container image built in the background during setup | 3m22s to the last verification job | 3m11s (image) | T035 95s to 17s; publisher hit a one-off HTTP 403 creating the release, next run published |
| 2026-12-14 | 49357853544 | f17a169 | Same layout, next main push | 4m18s after its queued wait (6m11s including the wait) | 3m56s (image) | Image job varies 3m11s to 3m56s with runner contention; packaging and upload add 25s to 38s that pull requests skip |
