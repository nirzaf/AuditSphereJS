# Bank closing controls: matched sources only

For an active external-source QAR engagement, a preparer with the designated grant can record two distinct schedules: the selected ledger's closing control and a supplied statement CSV for the same period, account and date. A different authorized reviewer approves each exact schedule. When the two signed controls match, a preparer can preview and record the comparison. A separate reviewer can then approve that comparison. Source changes invalidate the old basis; a lost acknowledgment can be recovered from the original actor's receipt without making another entry.

## Evidence

- [PostgreSQL HTTP integration](../../../apps/api/tests/fee-payments-ui.integration.ts) covers source selection, separate approval, exact six-decimal controls, changed source or item rejection, scoped reads, review and receipt recovery.
- [Two-source Chromium journey](../../../scripts/parity/native-bank-schedules.live.ts) records each schedule in the Angular UI and independently approves it.
- [Closing-comparison Chromium journey](../../../scripts/parity/native-bank-reconciliation.live.ts) records the comparison, recovers its original receipt after a dropped response, and verifies independent approval through the real API.
- [Schedule migration](../../../prisma/migrations/202612170181_native_bank_schedule/migration.sql) and [comparison migration](../../../prisma/migrations/202612170182_native_bank_reconciliation/migration.sql) retain separate, scoped event history. Preserve that history when rolling the application back.

The witnesses use synthetic data. They do not independently verify a bank statement or opening balance, support timing differences or proposed correction journals, attest external bank confirmation, or certify an audit. No bank, production account, production migration or live rollout was involved.
