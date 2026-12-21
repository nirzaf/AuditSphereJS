# 2026-12-21 · Historical finance upgrade and recovery evidence

- **Contributor:** Codex backend/verification lane. **Base:** `292f82f120d0a4822fd11ec147fa1e9d8dd17f92`.
- **Owned files:** `scripts/parity/rehearse-upgrade.ts`, `scripts/parity/rehearse-upgrade-finance.ts` and [the C26 finance-recovery note](../../evidence/C26/upgrade-receivables-checkpoints-2026-12-21.md). No archive, workprogram, consolidation, browser files, migrations or provider configuration.
- **Scope:** OPS-03 / AC-49, with local AC-41 financial history. Seed two firms' posted receivables before the historical upgrade; preserve exact accepted amounts/decisions in the upgraded source and both restored checkpoints. No real .NET export, production data, operator actions, PITR measurement or traceability promotion.
- **Checks:** Run the normal isolated `migration:rehearse`, strict/affected builds, lint, workflow/diff checks, and focused historical receivables suites. No loosening of existing rehearsal assertions or CI.

The 108 → 324 isolated rehearsal confirmed both receivables at both restore points, and left the upgraded source unchanged. Production/staging recovery and full migration remain separate.
