# T055 handoff — engagement identity and reusable lifecycle queries

Status: `IN_REVIEW` (independent review pending). The identity view distinguishes commercial, planning and fieldwork readiness from the authoritative lifecycle evidence; a substituted engagement id resolves nothing and the duplicate client/period/name policy is explicit. All three ACs proven in `tests/acceptance-cases.integration.ts`.

Commands: `pnpm verify:task -- T055` (build:server + acceptance-cases integration suite, PostgreSQL 18.6 Testcontainers).

### 2026-12-20 · Planning readiness

The engagement identity now uses Governance's planning readiness read to include current risk routing. On 9528031f plus this change `bun --bun run verify:task -- T055` passed the build and acceptance cases (12.80 seconds). [T087](../T087/handoff.md) exercises the separate approval and readiness flags against actual staffing and clearance changes. No schema or API shape changes.
