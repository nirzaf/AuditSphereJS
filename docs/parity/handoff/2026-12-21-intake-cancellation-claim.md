# AC-48 and OPS-02 · Accounting upload cancellation

Integration maintainer at cfc64f32. Claim packages/server/src/modules/fieldwork/{period-ui-controller,period-ui,ledger-upload}.ts, apps/api/tests/period-intake-ui.integration.ts, docs/evidence/{T044,T156}/handoff.md, docs/evidence/C26/ac48-intake-envelope.md and docs/parity/requirements-html-checklist.md. Exercise disconnected trial-balance and ledger imports under real lock contention, retry and existing validation. Preserve committed periods, single-transaction ledger seals and existing authority.

Additional scope after browser failures: scripts/parity/intake.live.ts for exact region alignment and separate reviewer fixture selection.

Released after [local verification](../../evidence/T044/handoff.md#2026-12-21--accounting-upload-disconnects).
