# R23-D07: dated VAT, the advance as a liability, and income on release

Adopted rule: "Advance is a liability. Revenue follows the engagement letter and is recorded
on release after finance confirms it. VAT settings are effective-dated. Contribution is
labelled not accounting profit. Staff cost is actual approved cost only."

## What was missing

- Invoices accepted only a setting without tax, and it had no start date.
- Nothing moved a fee from the advance to income when the report was released.
- Finance could issue a credit note alone. There was no write-off and no refund.
- A manager could approve time that is not charged to the client, and everyone who could
  read the practice analytics saw staff cost and margin.

## What is there now

- **Invoice accounting** (`/app/finance/invoice-accounting`). Finance records the VAT rate
  with the day it starts and the ledger accounts. Another person, a Partner, confirms it.
  A confirmed setting never changes; a later one starts today or later and keeps the
  receivables and advance accounts.
- A fee invoice carries the VAT rate of the day it is drafted, in Qatar time. The rate is 0
  while no confirmed setting covers that day. Net, VAT and total are shown apart, and the
  agreed fee stays without VAT.
- Finance prepares ledger entries from invoices, receipts, credits and refunds. Each is an
  ordinary draft journal that another person reviews and posts. The advance account must be
  a liability account.
- The income entry is refused until the final documents of the engagement are released. Finance
  then confirms that the signed letter supports it and names the clause. The entry keeps
  the letter, the release time, the clause and the person. Credit notes made before the
  release reduce the income.
- Credit notes, write-offs and refunds are requests. A firm-wide Partner who did not ask
  decides. A refund can only take money of a receipt that no invoice uses.
- Only a Partner of the engagement approves time that is not charged. The analytics list
  its lifetime total for each engagement.
- Staff cost and margin are shown to Partners and finance managers only. They use recorded
  approved cost; a missing cost stays "unavailable". Contribution is labelled as not
  accounting profit.

## Files

- Migration `202612240010_invoice_income`: `FirmInvoicePolicy`, `BillingAdjustment`,
  `FeeIncomeEntry`, `BillingCreditNote.kind`. PostgreSQL refuses changes to confirmed
  settings, decided requests and income entries, and one person in both roles.
- `modules/practice/invoice-policy.ts`, `billing-adjustments.ts`, `billing-entries.ts`,
  `invoice-income-ui-controller.ts`; changes in `billing.ts`, `billing-commands.ts`,
  `invoice-workspace.ts`, `practice-analytics.ts`, `native-time.ts`, `offboarding-finance.ts`.
- `features/finance/invoice-accounting.ts`, `invoice.ts`, `features/practice/analytics.ts`,
  `time.ts`, `features/commercial/fee-agreement.ts`.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `invoice-income-ui.integration`, complete application on PostgreSQL: setting recorded and confirmed, 5% VAT on a fee invoice, receipt, credit note, write-off, refund, refusal before release, income of 19,000.00 after release, a later credit note against income | pass; the ledger's receivables equal the unpaid invoices and the advance account ends at 0 |
| The same suite: the recorder confirming, the requester approving, staff without finance rights, an outdated page, a change by the database owner | refused |
| `practice-analytics-ui.integration`: finance sees staff cost, an administrator does not | pass |
| `workflow-tasks-ui.integration`: a manager cannot approve no-charge time, a Partner of the engagement can | pass |
| The page in Chromium at 1440 and 390 px | pass |

## Limits and questions

- Finance and a Partner must record and confirm the first setting after the update. Until
  then invoices have no VAT and no billing entry can be prepared.
- An invoice keeps the rate of its draft. There is no command that cancels a draft invoice,
  so post old drafts before a new rate starts.
- Engagement letters say nothing about VAT. The firm decides on that wording before a rate
  above zero is used, and its accountant confirms the rate and its date.
- No VAT return is produced.
- The earlier invoice service under `/api/v1` (`EngagementInvoice`) still accepts invoices
  without tax only. The application does not use it for client fees.
- This is not a review by a qualified accountant. The finance owner confirms the accounts
  and the treatment with the first real entries.
- Rollback: the previous release ignores the new tables. It cannot post an invoice that
  carries VAT, so credit such invoices before going back.
