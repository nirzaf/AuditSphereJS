# C04 · Client archive snapshot export and isolated restore (18 December 2026)

This is a bounded synthetic verification of **Step X (Client archive and restore)** in the [practice-management lifecycle](../../../PRACTICE_MANAGEMENT_LIFECYCLE.md), extending [client offboarding & lifecycle history](handoff.md) with verified snapshot export and isolated restore checks.

## What is verified

- **Archive-gated retention export:** [`exportClientArchiveSnapshot`](../../../packages/server/src/modules/commercial/client-archive-ui.ts) requires `clientPreparationScope` (refusing engagement-only and cross-firm actors with `403 scope.denied`) and an `ARCHIVED` client ending in an `ARCHIVED` `ClientLifecycleEvent` (refusing `ACTIVE` or restored clients with `409 gate.blocked`). Under `RepeatableRead` isolation, it exports `client-archive-snapshot.v1` containing the client identity, monotonic `ClientLifecycleEvent` history, and append-only `ClientOffboardingRecord` receipts with exact `SHA-256`.
- **Isolated restore verification:** [`verifyAndRestoreClientArchiveSnapshot`](../../../packages/server/src/modules/commercial/client-archive-ui.ts) verifies the `SHA-256` digest, `client-archive-snapshot.v1` schema, `firmId`, `clientId`, strictly increasing `lifecycleEvents` revisions, and final `ARCHIVED` state before writing `client-archive-snapshot.json` into an isolated temporary directory.
- **Reversibility & negative boundaries:** Restoring the client back to `ACTIVE` (`PUT /api/ui/clients/:id/archive-state`, revision `2`) blocks retention export again (`gate.blocked`), and wrong-firm or tampered snapshot bytes fail closed with zero files written to the restore directory.

## Commands and observed results

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-archive-ui.integration.ts` — passed **1/1** in **17.70 s** (**19.07 s** wall) on Testcontainers PostgreSQL 18.6 + live NestJS/Fastify HTTP.

## Explicit boundaries and non-claims

- Uses synthetic firms, clients, and disposable Testcontainers PostgreSQL 18.6 only.
- Does **not** verify live external access revocation, full non-finance offboarding checks (which still return `UNKNOWN` where unimplemented), or live tenant offboarding.

## 20 December 2026 · Preserve each restored client archive

On base `e19405af`, the client-archive fixture followed the normal signed-in profile workflow through revision 3, restore, and a new archive at revision 5. Both exports were valid, but placing revision 5 in the same isolated directory replaced the revision 3 file. This is a local restore-verifier gap, not a change to the [pinned .NET client archive state command](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PracticeCrmService.Relationships.cs) or the `client-archive-snapshot.v1` format.

The verifier now stages the complete snapshot in the destination directory and publishes it with a filesystem operation that cannot replace an existing path. A byte-identical retry returns the same receipt. A different valid revision leaves the prior file intact and must use its own empty destination. The test checks that both revisions retain their original bytes and offboarding receipt count, that no staging files remain, and that digest and client checks still run before output. Choose an isolated filesystem that supports hard links; the verifier fails rather than falling back to an overwrite. This does not establish production recovery, off-host custody, or external access disposition.

## 2026-12-22 · Client archive authority and history

Baseline 0c717698, synchronized to d47724b2, Bun 1.5.0 and disposable PostgreSQL 18.6. The original archive fixture passed in 22.09 s. Three new checks initially failed.

- An engagement-only commercial grant could archive a client through the profile service even though the UI command returned 403. Archive transitions now require client preparation authority. The fixture denies archive, restore to active and restore to suspended, with no partial legal-name edit or event. A client-wide grant permits restore and re-archive, including a legacy history starting with RESTORED.
- When the profile update waited behind a restore, it returned ARCHIVED while the latest event was RESTORED at revision 6. The writer now compares the committed status under the client lock and checks authority again. PostgreSQL observed the blocked writer. After the restore committed, revision 7 recorded the archive and exported successfully.
- An export with revisions 1 and 3 passed restore when supplied with a matching digest. Both paths now verify the complete sequence. Restore also refused repeated states, noncanonical revisions, malformed timestamps, duplicate receipt IDs or request keys, false approval status, duplicate acknowledgements and invalid UTF-8 with no files published. An incomplete history in the disposable database blocked export.

`RUN_CLIENT_ARCHIVE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/client-archive-ui.integration.ts` passed in 10.21 s with AUDITSPHERE_NODE_BIN pointing to Node 26.15.0. The first run reported 403 on the separate progress panel because its work grant had been revoked earlier. The fixture now authorizes one synthetic audit per client for that panel. Commercial authority stayed unchanged. Chromium showed archived history without a restore button for the restricted client, then restored at 1280 px and archived at 390 px on the authorized client. Reloads retained each change. The requests carried revisions 7 and 8, export reached revision 9, and the journey recorded no page errors or failed UI API responses.

`bun --bun run verify:task -- T052`, `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-creation-ui.integration.ts` and `bun --bun run test:ui --include=apps/ui/src/app/features/clients/client-workspace.spec.ts --include=apps/ui/src/app/features/clients/client-offboarding-readiness.spec.ts` passed (41 Angular tests). No migration or API shape change. Preserve previously retained evidence. Reverting the checks would reintroduce the authority and history gaps. External access revocation and tenant exit remain unverified.

Final `bun --bun run lint`, `bun --bun run verify:affected` (type checking, both production Angular builds, 629 unit tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-archive-ui.integration.ts` (19.57 s) passed.

## 2026-12-22 — Retained offboarding evidence

At 09731a19 a disposable PostgreSQL record with a structurally valid envelope acknowledged EXTERNAL_ACCESS even though the retained assessment said UNKNOWN. Replay and recovery both returned HTTP 200 and the archive export succeeded. This was a fixture inserted directly into the test database. The ordinary creation path already rejected this input. Main advanced to 0c12997c during the investigation.

Replay, recovery and export now check findings against counts, section and overall states, distinct finding keys, and acknowledged actions. They compare the reviewed archive state with the event at that revision. For a review before recorded history, the first event distinguishes an ordinary client from a legacy archive. Valid receipts remain recoverable after later status changes. No existing receipt is rewritten. A contradictory receipt blocks the operation for investigation.

The v1 file contains summary fields only. Restore rejects unknown action names, administrative or external access acknowledgements and generation values outside the canonical positive PostgreSQL bigint range, even if the supplied digest matches. It cannot reconstruct omitted assessment facts. This is local consistency evidence only. Tenant revocation, provider retention and external access disposition remain open.

## Retained review coverage

On base `5cfb47c`, replay returned HTTP 200 for a retained review missing the access section. The aggregate still showed action required because of open work. The shared receipt validator now requires the five commercial review sections with their corresponding findings. Fee milestones and reconciliation findings can appear separately or together. Staff grants and external access must both remain unknown with null counts, even when all other findings are resolved.

Five focused tests passed with 37 assertions. Disposable PostgreSQL verified HTTP 409 on replay and recovery and rejection of the incomplete review at export. With RUN_CLIENT_ARCHIVE_BROWSER=1, Chromium exercised normal client archive, restore, history and client-wide authority. The malformed snapshot checks ran through the API and export service. The v1 export still contains only summary fields. A retained review with incomplete coverage needs investigation. No retained data was rewritten and no external access was verified or revoked.
