# Claim: operator commands and records archives, 17 December 2026

Contributor: Claude Duet. Base: `ed5c8ec`. This supersedes the [dependency note](2026-12-17-operator-commands-dependency.md): no maintainer schema for these capabilities was on main, so Duet takes them.

Migration numbers claimed, in order: `202612170167_operator_commands` and then `202612170168_records_archives` (the second is a proposal until its work starts). Other contributors please allocate after these. Files will be listed here as each change lands.

## Landed: operator commands

- Migration `202612170167_operator_commands`; `packages/server/src/modules/microsoft365/operation-commands.ts`; operation discovery, runtime and administration controller in the same module; quarantine check on the provisioning claim.
- Tests: `packages/server/tests/operation-commands.test.ts`; `apps/api/tests/operator-commands-ui.integration.ts` (CI shard 6). Source mapping: D-P68.
- Not performed: real-browser checks of the operations screen at 390 px and 1440 px (no browser in this checkout).
