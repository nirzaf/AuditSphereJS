# Direct archive read-back after local WAL replay

Codex claims the following disconnected synthetic fixture paths on base `4a5ba2e09c890f7d9e02fc50288c22751c2b0e05` on 22 December 2026 UTC:

- `apps/api/tests/archive-pitr.ts`
- `apps/api/tests/audit-release-archive-ui.integration.ts`
- `apps/api/tests/restored-archive-readback.ts`
- `docs/evidence/C26/ac49-physical-recovery.md`

Use the promoted disposable server itself for the previously verified standard API role and a new synthetic session. Preserve exact ledger, archive manifest, restored content and write-refusal evidence, and keep post-target data on the primary. The port is confined to the test container and the host loopback. No production or tenant connections, keys, flags, release/package code or test-gate changes.

The signed-in disposable PostgreSQL run passed on the claimed source and matched the four-file archive, invoice and ledger evidence directly from promotion. See the dated [recovery witness](../../evidence/C26/ac49-physical-recovery.md#2026-12-22--read-the-promoted-wal-recovery-directly). No future archive files are reserved by this note.
