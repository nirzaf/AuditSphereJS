# AC-43 and AC-46 verification slice — download refusals, tenant fences and site boundary

Date: 2026-12-19. Read-only analysis follows the earlier gap report; this slice adds tests and documentation only.

## Files changed

- `apps/api/tests/acceptance-cross-firm-ids-ui.integration.ts`
- `apps/api/tests/m365-tenant-connection.integration.ts`
- `apps/api/tests/m365-selected-resources.integration.ts`
- `apps/api/tests/m365-workspace-provisioning.integration.ts`
- `docs/microsoft365/current-tenant.md`
- `docs/microsoft365/permission-matrix.md`

No production code, schema, migration, contract, package manifest, CI or shared traceability register was changed.

## AC-43 — five engagement-scoped download routes

The AC-43 integration test now includes the controllers for the deliverable bundle, PBC PDF, management letter,
representation letter and representation scan downloads. Its Fastify module excludes the routes from the `api/v1`
prefix exactly as the application does, and supplies the two optional representation test-policy providers so the
representation routes reach their normal scope checks rather than returning early because the policy is absent.

The test calls each route with another firm's identifier in the artifact-id position: Bravo's engagement, client
and lead identifiers are used for the bundle, PBC upload, management letter, representation and scan paths. The
shared `refusedDownload` helper asserts:

- exact status: 404 for the deliverable bundle (no such bundle exists in the caller's scope), 403 for the other four;
- no `Content-Disposition`, no `X-Content-SHA256`, no downloadable content type;
- no Bravo marker or other-firm bytes in the response body.

Limitation: this is an identifier-swap/refusal test, not a full fixture of a Bravo-owned downloadable artifact.
Creating valid other-firm release, representation and scan fixtures would require their complete verification chains
(the representation draft/scan tables have enforced foreign keys and triggers). The existing commercial document
download swap still proves a real cross-firm artifact is readable only by its owning firm.

## AC-46 — wrong-tenant and unassigned-site refusals, ADR-0006 boundary

- `m365-tenant-connection.integration.ts` adds: a consent callback returning another tenant is denied, the attempt
  records that returned tenant and is consumed (state `DENIED`, connection still `REQUIRED`); an otherwise valid
  identity token whose `tid` is another tenant is rejected with `?result=identity-blocked`, spends the attempt, and
  records no tenant consent evidence.
- `m365-selected-resources.integration.ts` makes the simulated Graph token tenant switchable and adds: a
  client-credentials token for another tenant fails the selected-site boundary check closed (`gate.blocked`).
- `m365-workspace-provisioning.integration.ts` adds an unassigned-site case: the stand-in Graph answers 403 as an
  uncovered selected site. The worker fails the operation with `selected-site-access-denied`, leaves the workspace
  `WAITING_FOR_INTEGRATION` with the same last error and creates no folder or repository binding; the reviewed
  administrator route also refuses (`gate.blocked`) and records `BLOCKED_CONFIGURATION` without a binding. The test
  is now tagged `[AC-46]` so traceability can pick it up.
- `docs/microsoft365/permission-matrix.md` and `docs/microsoft365/current-tenant.md` now record the ADR-0006
  residual boundary: assigned staff Full Control on a client SharePoint site can reach sibling engagement folders
  directly and cannot be reduced by application engagement or selected-site permissions. The notes state that D08 is
  pending, that no revised staff site-right model is approved and that no tenant grant or group was changed.

Remaining gap: these are loopback stand-in checks, not live Microsoft 365 tenant/provider acceptance. The staff
Full-Control boundary remains a documented limitation; narrowing it still needs a D08 owner decision and provider
verification.

## Commands and results

```
bun scripts/run-bun-tests.ts --integration apps/api/tests/acceptance-cross-firm-ids-ui.integration.ts \
  apps/api/tests/m365-tenant-connection.integration.ts apps/api/tests/m365-selected-resources.integration.ts \
  apps/api/tests/m365-workspace-provisioning.integration.ts
```

- AC-43: 1 pass, 0 fail (13.46 s)
- m365-tenant-connection: 1 pass, 0 fail (9.98 s)
- m365-selected-resources: 1 pass, 0 fail (9.92 s)
- m365-workspace-provisioning: 1 pass, 0 fail (20.83 s)

Also run after the edits:

```
bunx eslint apps/api/tests/acceptance-cross-firm-ids-ui.integration.ts apps/api/tests/m365-tenant-connection.integration.ts \
  apps/api/tests/m365-selected-resources.integration.ts apps/api/tests/m365-workspace-provisioning.integration.ts
bunx tsc -p tsconfig.tests.json --noEmit
```

Both completed without output (no lint or type errors).

Shared traceability registers (`docs/parity/traceability/*`) were not edited; the lead should regenerate the register
from the tagged tests and check the AC-46 evidence path now includes `m365-workspace-provisioning.integration.ts`.
