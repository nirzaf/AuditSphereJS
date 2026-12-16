# Manual native client journals: first period and draft

Source: AuditSphere 68b736788a1b960d3b3ad8da80909b102e636d7d. Three mapped operations (create, list, detail) plus a restricted native branch on the existing reporting period command. Not full operational accounting.

## Admission and scope

* Requires the [current native mandate and profile](native-bookkeeping-2026-12-16.md) and opt-in flag. No seeded authorizations. Both actions require a role-matched seat and client or firm work grant. First period setup needs separate `NATIVE_PERIOD_MANAGE`; draft creation needs `NATIVE_OPERATIONAL_JOURNAL_DRAFT`.
* An explicit native profile ID and current client acceptance decision ID select the native period branch. One first period per client, revision 1, DRAFT, same functional currency, no prior period, **no opening balance claim**. Its ID is never a valid legacy period, trial balance, GL import or book. No external profile conversion.
* An additional exact acceptance decision ID is required for new journals. A single independently published chart must cover the accounting date. All codes resolve exactly to active posting accounts on it. No AR/AP control or invoice workflows. Two to 100 nonnegative, one-sided amounts, exactly balanced without rounding, at most 13 integer and six significant fractional places. Journal number is unique per client period. Header and all lines commit together.
* Read filters and counts cover only this native manual register; stopping the service does not promote another authority or erase history. This draft checkpoint has no posting, review, reversal or external effects.

## Verification and retention

Local synthetic PostgreSQL tests exercised real acceptance, independently published chart, period and journal writes, stale mandate, missing authority, duplicates, malformed figures, wrong dates/accounts, no external period and denied trial-balance read. The local production Angular journey uses `RUN_NATIVE_BOOKKEEPING_JOURNAL_BROWSER=1` to check the reviewed inputs, two commands, persisted list and exact retained lines. Migrations 123–124 and pg_dump recovery were exercised locally. Disable the native feature flag to stop new commands and preserve all records. No production migration or external ledger was used.
