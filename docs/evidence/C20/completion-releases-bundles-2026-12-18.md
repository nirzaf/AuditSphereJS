# C19, C20 & D02 — Manager Review, Completion Workspace, Holding Letters, Release Candidates, and Five-Part Deliverable Bundles (2026-12-18)

## Scope

Implements and verifies bounded PostgreSQL + Fastify HTTP end-to-end persistence and D02 access controls across 9 endpoints:

1. **Manager Review Readiness (`GET /api/ui/engagements/:id/manager-review`)** — `packages/server/src/modules/fieldwork/completion-snapshot.ts` + `reporting/audit-completion.ts`
   - Aggregates real database readiness across the 165+ procedure catalogue, manual procedure results, sample selections, unresolved review threads, open confirmations, bank reconciliations, audit difference aggregates, SRM, and Partner clearance.
2. **Completion Workspace Read (`GET /api/ui/engagements/:id/completion`)** — `AuditCompletionUiController` + `audit-completion.ts`
   - Returns the exact Angular `decodeCompletion` projection (gates, representations, financial package evidence/decisions, Partner clearance, EQR status, opinion, deliverables, release candidate/checkpoint/issue state, deterministic five-part ZIP bundle digests, freeze countdown + amendments, audit trail, holding letter, and D08 report signing state).
3. **Holding Letter Dispatch (`POST /api/ui/engagements/:id/holding-letter/dispatch`)**
   - Persists append-only `AuditHoldingLetter` records when unresolved confirmations exist and rejects dispatch (`409 HOLDING_LETTER_NOT_REQUIRED`) when zero confirmations remain open (`prisma/migrations/202612180195_audit_release_candidates_bundles_holding_letters/migration.sql`).
4. **Release Candidate, Checkpoint & Issue (`POST /api/ui/engagements/:id/completion/release-candidate`, `GET /api/ui/releases/:id`, `POST /api/ui/releases/:id/checkpoint`, `POST /api/ui/releases/:id/issue`)** — `packages/server/src/modules/reporting/audit-release-candidates.ts`
   - Optimistic-versioned `AuditReleaseCandidate` (`READY` -> `ISSUED`), append-only `AuditReleaseCheckpoint` verifying uploaded base64 manifest SHA-256 bytes against the candidate digest (`409 CHECKPOINT_DIGEST_MISMATCH` on tamper), and gated release issuance through `issueAuditRelease`.
5. **Five-Part Deliverable Bundle Download & Portal Receipt Acknowledgment (`GET /api/deliverable-bundles/:bundleId/download`, `POST /api/ui/portal/bundles/:id/acknowledge`)** — `DeliverableBundlesDownloadController`, `PortalPackageController`, `packages/server/src/platform/zip-writer.ts`, `reporting/audit-bundle-archive.ts`, `platform/portal-auth.ts`
   - Deterministic PKZIP serialization (`STORE` with `crc32` and fixed epoch timestamps) so SHA-256 digests match across completion UI reads, staff/portal ZIP downloads, and portal receipt acknowledgments.
   - Implements D02 `portalReleasedBundleSnapshot` in `platform/portal-auth.ts` (and cookie path `/api/deliverable-bundles` in `portal-auth-controller.ts`) so client portal memberships whose operational uploads are frozen (`releasedAt` set) can still download and acknowledge released bundles while fencing concurrent revocation and cross-engagement access.

## Verification

Measured locally on top of `5c34f7a2`:

- `bun --bun run build:server` — exited 0.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-releases-bundles-ui.integration.ts` — 1/1 pass (17.28s test / 19.86s total against Testcontainers PostgreSQL 18.6).
- `bun scripts/parity/matrix.ts` — regenerated `docs/parity/matrix.tsv` (**806 HTTP candidates, 970 total rows**).
- `bun --bun run verify:affected` — passed (boundaries, `tsc -b`, `ng build web`, `ng build ui`, and **530 pass / 0 fail across 108 files**, 83,266 assertions in 14.92s).
- `bun --bun run lint` — passed (`verify-tooling`, `eslint .`, `boundaries`, `skills:check`, `parity:check`).
- `bun scripts/verify-ci-workflow.ts` — passed.

## Boundaries & Remaining External Gaps

- Live external email delivery receipts, external PAdES/HSM cryptographic signing, and live Purview/SharePoint custody remain externally unverified.
