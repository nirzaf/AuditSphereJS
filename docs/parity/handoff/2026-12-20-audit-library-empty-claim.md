# Claim: empty audit programme library (2026-12-20)

Contributor: Claude Duet. Status: fixed, pending the browser run.

Found by the browser render check: `/app/audit/library` shows a generic error for an authorized Partner because `GET /api/ui/audit/library` answers 404 when the firm has no active independent catalogue policy. The source `AuditProgramLibraryQuery.GetLibraryAsync` answers an empty library (no versions, no selected version, no sections) when the firm has no programme versions.

Change: `packages/server/src/modules/fieldwork/native-controlled-catalogue.ts` returns the empty library view for the library read only, when the database reports no active catalogue after it has authorized the actor (`native_ctl_catalogue_actor` runs first and raises only 42501). Preparing and publishing stay unavailable without a policy, so `canPrepare` and `canPublish` are false. Section reads and every write are unchanged. Test in `apps/api/tests/screen-render-ui.integration.ts`. No migration.
