# R23-D01: the released report, the balance invoice and the final bundle

Rule: "Partner releases the approved financial statements; the balance invoice is drafted only
if the advance is fully paid; finance posts it; the five-part bundle ships with it. An unpaid
balance never holds the signed report. A signed letter's own invoice trigger governs."

The project owner asked for this rule on 2026-12-23. The engagement partner and the finance
owner have not signed it in the sign-off record yet.

## What was missing

- The balance invoice of a fee agreement was always refused, because nothing recorded the
  release of the statements.
- The final bundle accepted only an invoice of the earlier billing service. A client of the
  present fee-agreement flow could therefore never receive the final bundle.
- Nothing looked at overdue fees of an earlier year, although the sign-off record names them
  as a threat to independence.

## What is there now

- **Release.** The Engagement Partner's authorization of the signed report is the release. It
  drafts the balance invoice at once, if the advance is fully paid. Finance has it approved
  and posts it. If the draft cannot be made, the release stands and finance drafts it later.
- **Bundle.** With a fee agreement, the bundle needs the posted balance invoice, paid or not.
  A draft is not enough. Engagements of the earlier billing service keep their final invoice.
- **A letter with its own day.** Finance records the clause of the signed letter on the fee
  agreement. The release then drafts nothing, finance drafts the invoice on the agreed day,
  and the bundle names the clause while there is no invoice. The record can be withdrawn until
  the balance is invoiced. Every version is kept.
- **Overdue fees of earlier work.** Before the next audit report is authorized they are
  settled, or the Engagement Partner assesses the threat on the engagement page. The
  assessment covers exactly the invoices it lists, up to the amount owed on that day. An
  invoice without an approved due date counts as overdue.

If the advance is no longer fully paid at the release (for example after a reversed receipt), no
balance invoice can be drafted. The signed report is still authorized, but the bundle waits.

## Files

- Migration `202612240011_balance_invoice`: `FeeBalanceTrigger`, `OverdueFeeAssessment`, and
  `balanceInvoiceId` and `balanceTriggerId` on `AuditDeliverableRelease`. PostgreSQL keeps
  both tables append-only and requires exactly one fee note for each release.
- `modules/commercial/balance-trigger.ts` and its controller, `fee-agreements-ui.ts`,
  `fee-invoice-drafting.ts`, `fee-settlements-ui.ts`; `modules/practice/prior-fees.ts`,
  `billing.ts`; `modules/governance/overdue-fees.ts` and its controller, `lifecycle.ts`;
  `modules/reporting/audit-release.ts`, `audit-bundle-archive.ts`.
- `features/commercial/balance-trigger.ts`, `fee-agreement.ts`,
  `features/engagements/overdue-fees.ts`.
- The gate `PRIOR_FEES_OVERDUE` is new in the lifecycle contract.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `balance-invoice-ui.integration`, complete application on PostgreSQL: refusal before the release; the release drafts one invoice of 10,000.00 under the Partner's name; repeating the release adds none; the bundle gate opens when finance posts it | pass |
| The same suite, next year: the unpaid balance stops the next report until the Partner accepts it; a refusal by the Partner, an outdated list, another decision with the same request and staff without the right are refused | pass |
| The same suite: the letter's own clause, its withdrawal, and a change of either record by the database owner | allowed, allowed, refused |
| `confirmation-opinion-ui.integration`: a real bundle is refused while the balance invoice is only approved, and its fifth part names the posted invoice | pass |
| The engagement page and the fee settlement page in Chromium at 1440 and 390 px | pass |

## Limits

- The rule is not signed by its two professional owners.
- The five legal checks are open, among them the invoice triggers in engagement letters.
- Rollback: the release columns stay readable without the new code, but a release made with a
  balance invoice has no `finalInvoiceId`, so the earlier version cannot list its fee note.
