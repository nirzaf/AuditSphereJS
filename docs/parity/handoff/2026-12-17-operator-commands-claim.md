# Claim: operator commands and records archives, 17 December 2026

Contributor: Claude Duet. Base: `ed5c8ec`. This supersedes the [dependency note](2026-12-17-operator-commands-dependency.md): no maintainer schema for these capabilities was on main, so Duet takes them.

Migration numbers claimed, in order: `202612170167_operator_commands` and then `202612170168_records_archives` (the second is a proposal until its work starts). Other contributors please allocate after these. Files will be listed here as each change lands.

## Landed: operator commands

- Migrations `202612170167_operator_commands` and `202612170189_operator_safety_bootstrap_definer` (the firm-creation trigger runs as the migration owner, so the API role needs no write access to safety state); `packages/server/src/modules/microsoft365/operation-commands.ts`; operation discovery, runtime and administration controller in the same module; quarantine check on the provisioning claim.
- Tests: `packages/server/tests/operation-commands.test.ts`; `apps/api/tests/operator-commands-ui.integration.ts` (CI shard 6). Source mapping: D-P68.
- Not performed: real-browser checks of the operations screen at 390 px and 1440 px (no browser in this checkout).

## Released: records archives (18 December 2026)

Duet is not taking the Records archive routes (`api/ui/records/*`, `GET api/ui/engagements/{id}/archive`). In the source they start from an issued release with its checkpoint and manifest (`ReleaseService`, `FileFreezeService`, `RecordsArchiveService.EnsureArchiveAsync`), and the release, signing and completion routes are not served yet (see [the release-to-archive differential](2026-12-17-release-archive-differential.md)). Building archives first would mean tables with no real release to bind. `202612170168_records_archives` is withdrawn and stays unused; whoever builds archives after the release path should allocate the next free number.
