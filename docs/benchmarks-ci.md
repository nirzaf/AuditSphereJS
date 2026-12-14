# CI timings

Wall clock is from run start to the last job's completion on GitHub-hosted `ubuntu-24.04` runners. "PR path" is the longest verification job, which is what a pull request waits for (publication never runs on pull requests). Append new rows; never edit earlier ones.

| Date | Run | Commit | Change | Full pipeline | Longest verification job | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-12-14 | 49344263055 | 2a7cd41 | pnpm-era baseline | 9m35s | 9m13s (integration shard 1) | Browser `--with-deps` install took 7m19s on that runner |
| 2026-12-14 | 49352251072 | 8a3be37 | All jobs on Bun | 6m22s | 4m37s (image) | Publisher spent 77s downloading the unused compatibility image |
