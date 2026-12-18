# Bun 1.5.0 runtime upgrade

Date: 2026-12-19. Scope: move the repository's pinned runtime from Bun 1.4.5 to Bun 1.5.0 without changing application behavior, schema, contracts or production deployment. This is a runtime/toolchain change, not a new task acceptance.

## What changed

- **Runtime pins:** `package.json` now declares `packageManager: bun@1.5.0`, `engines.bun: 1.5.0` and `bun-types: 1.5.0`; `bun.lock` resolves `bun-types@1.5.0` with its published integrity.
- **Release-age exception:** `bunfig.toml` adds `bun-types@1.5.0` to `minimumReleaseAgeExcludes`. The Bun 1.5.0 release was published 2026-12-18T22:02:22Z and `bun-types@1.5.0` at 22:11:05Z, inside the repository's 86400-second age floor. The floor is unchanged and no other package was added to the exception list.
- **CI:** all six `oven-sh/setup-bun` job pins use `bun-version: 1.5.0`; `scripts/verify-ci-workflow.ts` enforces that exact value and `tests/acceptance-ops-release-readiness.test.ts` checks the package pin.
- **Container:** `Dockerfile` uses `oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d`. `docker buildx imagetools inspect oven/bun:1.5.0-slim` reported the same index digest (linux/amd64 `1b9b0bdb...`, linux/arm64 `adc26491...`).
- **Documentation and evidence:** current runtime references in `README.md`, `AGENTS.md`, the GitHub Actions and local-service runbooks, benchmarks guidance, the parity handoff, requirements crosswalk and traceability note now name Bun 1.5.0. `scripts/dependency-evidence.ts` requests Bun 1.5.0; `bun --bun run dependencies:check` refreshed the generated T005 registry evidence.
- **Generated XLSX fixtures:** Bun 1.5's rewritten compression codecs intentionally change compressed bytes. The three `fixtures/trial-balance/generated/*.xlsx` files and their `manifest.json` digest entries were regenerated with raw DEFLATE level 8 under Bun 1.5.0. The CSV files, every decompressed ZIP part, entry order and all non-digest manifest fields are identical. `fixtureVersion` remains 1 because the fixture data and structure did not change. New XLSX digests: 5,000 rows 98,034 bytes `4ef46dfd15c953960a201b0efcdfa94752bb3bf4d80861b4f95d2a1f837861b5`; 25,000 rows 487,134 bytes `b7fa9774fbd9619e598dc03f7f47e77124774255a75e694a23aef10657c73711`; 50,000 rows 975,609 bytes `0573fbef7fe88020f22817052a8915b6dd2bb480a3dd785d4d67aa895dae9041`. The pack is now 5,171,052 bytes (previously 5,381,703).

Bun's 1.5 release notes state that compressed output at nearly every level now has different bytes and that hashes of compressed files will change: https://bun.com/blog/bun-v1.5 . The previous record remains in [the T042 handoff](../T042/handoff.md); its 2026-12-15 note explains why the older bytes were retained on Bun 1.4.5. The refreshed digests are in [the fixture manifest](../../../fixtures/trial-balance/generated/manifest.json).

## Verification on macOS arm64 with Bun 1.5.0 (9749a871a)

| Command | Result |
| :--- | :--- |
| `bun scripts/verify-ci-workflow.ts` | Passed: CI workflow security, sharding and clean-install invariants. |
| `bun scripts/verify-bun-install-policy.ts` | Passed: exact runtime, locked dependency policy, peers and install-denial checks. |
| `bun --bun run verify:affected` | Passed: boundaries, server/typecheck and Angular production builds, 566 Bun tests across 114 files, 0 failures. |
| `bun --bun run test:unit` | Passed: 566 Bun tests across 114 files and 17 Angular web test files (97 tests), exit 0. |
| `bun --bun run lint` | Passed: ESLint, module boundaries, agent skills and parity checks. |
| `bun scripts/generate-tb-fixtures.ts --check` | Passed: 10 files, 5,171,052 bytes byte-stable under Bun 1.5.0. |
| `bun test tests/tb-fixtures.test.ts` | Passed: 8/8 fixture tests after regeneration. |
| `bun audit --audit-level=moderate` | Passed: no vulnerabilities in 992 packages. |
| Old/new fixture comparison | All three XLSX archives kept the same five entry names and identical decompressed parts; CSV digests and non-digest manifest fields were unchanged. |

## Limits and rollback

The Bun 1.5 container was checked by registry manifest digest; a full Linux image build belongs to hosted CI and is not claimed here. The desktop host is macOS arm64, so platform-specific runtime behavior on Linux is covered by the workflow, not this local run. Revert the runtime-upgrade commits and restore the prior XLSX/manifest bytes for Bun 1.4.5 to roll back; no database, schema or external-provider state is involved.
