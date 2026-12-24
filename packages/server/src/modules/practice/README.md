# Practice
Purpose: own the practice domain described in the architecture plan.
Owned use cases: staff time entries (T140: daily hours by phase and FSLI, append-only corrections, daily and weekly totals), firm chart, date-only periods, policy-gated balanced journals, immutable posting, exact reversals, period closure, firm trial-balance query and monthly firm Profit and Loss report from posted journals; classified office rent/facility, salary, benefits/end-of-service, overhead, petty-cash and partner-withdrawal journal drafts through explicit firm accounts, with posting delegated to the canonical journal gate; immutable expense classification metadata; separately posted expense-liability settlements; firm-private, scanned, immutable expense receipt versions; canonical firm-numbered engagement invoices with accepted-contract/fee snapshots and immutable lines, atomic deferred-fee recognition in the firm ledger, recorded single-invoice payments with linked cash/receivables postings, paid-state, one official receipt, and reasoned voids of unpaid invoices that reverse the invoice journal; pure contract-contribution calculation; effective-dated QAR charge-out rate cards, separate staff-grade assignments, and immutable time-entry charge-out snapshots. Explicit multi-invoice allocations, payment clearance, paid credit notes, AR aging and time-entry correction/approval workflows remain pending; time workflows are owned by T140/T141.
Owned tables: FirmRepository, PracticeAccount, PracticePeriod, FirmPostingPolicy, PracticeJournal, PracticeJournalLine, PracticeExpense, PracticeExpenseSettlement, PracticeExpenseReceipt, PracticeExpenseReceiptUploadSession, EngagementInvoice, EngagementInvoiceLine, InvoiceLedgerPosting, InvoiceNumberSequence, InvoicePayment, InvoicePaymentLedgerPosting, InvoiceReceipt, InvoiceVoid, PracticeRateCard, PracticeStaffGradeAssignment, PracticeTimeEntry.
Public services: createPracticeAccount, createPracticePeriod, approveFirmPostingPolicy, createPracticeJournal, createPracticeExpenseDraft, ExpenseReceiptService (attach, list, sweep), postPracticeJournal, reversePracticeJournal, closePracticePeriod, reopenPracticePeriod, practiceLedger, firmTrialBalance, firmTrialBalanceAccount, firmProfitLoss, firmProfitLossAccount, issueInvoice, recordInvoicePayment, issueInvoiceReceipt, voidInvoice, listInvoices, calculateContractContribution, validateContractContribution, ensurePracticeRateDefaultsForFirm, listPracticeRateAdministration, schedulePracticeRateCard, assignPracticeStaffGrade, calculatePracticeChargeOutValue, recordAuthorizedPracticeTimeEntrySnapshot; `public.js` publishes scalar advance/final invoice evidence for workflow gates.
Published events: none yet.
Consumed events: none.
Allowed dependencies: platform services, shared browser-safe contracts, and the published `commercial/public.js` accepted-contract reader used to snapshot the exact issued letter/proposal.
Forbidden dependencies: another module internals or owned-table mutations.
State transitions: the CURRENT gate definitions are available; production transition commands are not implemented yet.
Critical invariants: explicit firm-wide grants, optimistic versions and durable command idempotency, same-firm composite foreign keys for period, account, expense, receipt, repository and reversal references, non-overlapping periods, draft-free reasoned period close, privileged reasoned period reopen, open-period reversal dates, approved posting policy, active posting accounts, PostgreSQL-balanced nonzero double entry, posted immutability, exact reversing entries, serialized line/posting/period-close races, decimal strings and append-only audit. Expense recognition drafts use the canonical balanced journal and open-period checks; the caller must select accounts. Operating expenses require an EXPENSE debit and ASSET or LIABILITY counterpart. Partner withdrawal requires an EQUITY or partner-current LIABILITY debit and ASSET counterpart and cannot be coded as an expense by choosing a UI category. Posting remains subject to approved firm policy and `PRACTICE_POST`. Receipt uploads require current firm-wide Practice authorization, size/type checks, ClamAV scan, private temporary storage, an explicit `practice-private` repository binding in production, exact provider version/hash pinning, idempotency, append-only audit and an immutable attachment row. They never fall back to client evidence or working-file repositories. PostgreSQL enforces same-firm expense/repository relationships and upload-session transitions; worker cleanup retries only bounded stale temporary objects. The tenant currently has no `practice-private` folder grant, so live Graph receipt acceptance remains pending; local RustFS and fake-Graph database acceptance are covered. Invoice issuance snapshots only the exact accepted proposal pinned by an issued letter, derives 50/50 amounts from the accepted contract using decimal half-even rounding, serializes a per-firm number sequence, and permits one active invoice per contract milestone. Issuance requires approved deferred-fee/no-tax firm policy, accounts 120 and 200, and an open period containing the issue date; the invoice, posted recognition journal and immutable link commit together. PostgreSQL validates exact debit/credit amounts, requires every invoice to have its link, and requires an exact posted journal reversal before an unpaid invoice can become VOID. Invoice issue/payment/receipt/void commands recheck current authority before replay and use PostgreSQL `OperationRequest` keys scoped by firm, client, engagement, actor, action and caller key; request hashes use canonical JSON, and operation result, business writes and audit commit together. Payments cannot exceed the remaining balance; each payment commits one immutable journal that debits active posting account 100 and credits active account 120 for the exact amount. PostgreSQL validates the journal identity, scope, date and lines and requires the link at commit. Issued content, line snapshots, payments, receipts and void history are database-immutable; only an unpaid invoice with no payment can transition to VOID with a reason. Paid corrections require the not-yet-implemented credit-note workflow. Explicit multi-invoice allocations, payment clearance state, paid credit notes and AR aging remain open under their later workflows. Other existing Practice journal commands still use durable `CommandReceipt` rows. Contract contribution reports unavailable rather than zero whenever a rate, currency or input is missing, and is never labelled payroll-cost profit (D07). Rate cards and staff grades are firm-scoped half-open effective-date ranges with non-overlap and versioned end-date closure; mutations require explicit `PRACTICE_MANAGE`, audit and idempotency. Time snapshots bind the staff member, engagement, effective grade and rate, preserve the applied hourly rate and half-even charge-out value, and are database-immutable. Job grade is independent of access role (D12). Monthly P&L uses chart `INCOME`/`EXPENSE` kinds as its statement mapping, PostgreSQL NUMERIC signed movements and journal accounting dates; it excludes equity withdrawals, other balance-sheet accounts and charge-out analytics. Report exports carry month/comparison parameters, database as-of time and content hash; source drill-down is rejected when mapped posted sources have changed.
Relevant tests: tests/practice-ledger.integration.ts, tests/practice-expense-receipts.integration.ts, tests/practice-trial-balance.integration.ts, tests/practice-profit-loss.integration.ts, tests/practice-rates.integration.ts, apps/api/tests/practice-rates-api.integration.ts, packages/server/tests/practice-rates.test.ts, apps/web/src/practice-expenses.spec.ts, apps/web/src/practice-trial-balance.spec.ts, apps/web/src/practice-profit-loss.spec.ts, apps/web/src/practice-rates.spec.ts, tests/commercial-onboarding.integration.ts, tests/idempotency.integration.ts, apps/api/tests/contracts.integration.ts, tests/practice-analytics.test.ts and shared unit-of-work tests. Payment allocations/cash postings, credit notes, AR aging, time-entry UI and approval workflow, live Practice-folder Graph acceptance and live authorized rate administration remain pending.

Functional source: docs/requirements/CURRENT.md (unchanged v2.1). Decision defaults: docs/decisions/register.json. Production evidence and task completion remain separate from this module scaffold.

### Invoice-payment journal integrity

Each recorded invoice payment has one immutable `InvoicePaymentLedgerPosting` relation to a posted firm journal. The journal must debit account 100 cash/bank and credit account 120 receivables for the exact amount on the UTC payment date. PostgreSQL requires the posting link at transaction commit and rejects link edits or direct payment inserts without one. This supports a payment against one invoice; multi-invoice allocation and cleared-payment state remain separate workflow requirements.

The public advance evidence reader returns a single non-void advance with its contract revision, amount, currency, paid total and receipt. It rejects ambiguous invoices and recalculates the advance with the same decimal rounding as issuance. Governance verifies those facts against the letter and current approvals before admitting planning.

### Engagement content during the archive countdown

The internal register, statutory milestones, workflow task commands, standalone
time task creation, dependency changes and task evidence rules use
governance's published `archiveContentState`.
Check the scoped engagement under lock for mutations. Preserve authorized
receipt recovery. A missing enforcement deadline during countdown blocks new
edits, as does reaching the earliest scheduled deadline, even during a worker
outage. Only the committed freeze proves archival. Keep that distinction in
read models and user-facing messages.

While final release is pending, the same content controls use the approval
pinned by the current Partner authorization. A missing or mismatched
authorization blocks edits. Task queue and time workspace queries batch
the lookup over authorized engagements. The cutoff does not create a
release, an enforcement job or a committed archive lock.

The queue and time workspace use the same scoped archive deadlines as task
commands. A countdown row that names another release cannot grant editing
or shorten the current assembly window. Keep previously authorized receipts
readable when no applicable schedule remains.

## Assignment (R23-D08)

`engagement-authority.ts` and `native-work-authority.ts` decide who may open an
engagement's tasks, budget, milestones, time and communication records. A right
on the firm or the client is never enough: the person also needs a place on that
engagement's team, in a role that allows the work. Lists leave other engagements
out. Ending the assignment ends the place, unless another current right names
the engagement. `apps/api/tests/staff-assignment-boundary.integration.ts` asks
every engagement route as staff who are not on the team.

A new engagement has no team, so nobody could staff it by that rule. Until it has
an approver, `mayAssign` also accepts its first Engagement Partner from someone
who may name one (`approverNamingAuthority`, docs/parity D-P5), never for
themself and with the same certification and team rules.
`engagementPartnerChoice` serves the page where they do so. It shows the client's
name, the service, the period and the firm's partners, nothing from the file.

## Documents of the client

A published request takes one PDF at a time (`native-pbc-pdf.ts`). The reviewer named in the request checks the file, then accepts it or
returns it with a reason (`PbcDocumentDecision`, docs/parity D-P99). Acceptance goes through the platform's document upload: virus scan,
check for active content, storage, one immutable document version. The database allows one decision per file, only by that reviewer and
only for the checked bytes. The virus scan also runs before staff download the file (`platform/client-file-scan.ts`, docs/parity D-P108). After a return the client sends another file; the earlier one stays on record. `issuedNativeRequestReader`
reports an accepted request as resolved.

## Nest composition

`practice.module.ts` registers this module's controllers. Providers belong there too; `AppModule` only imports the module.

### Invoice accounting (R23-D07)

`FirmInvoicePolicy`, `BillingAdjustment` and `FeeIncomeEntry` belong to this module. `invoicePolicyOn` returns the confirmed
setting of a day in Qatar and `vatOn` (exported through `public.ts`) the VAT of a fee invoice drafted now. `BillingEntryService`
prepares draft journals with `sourceKind` `BILLING_*`; the ordinary review and posting follow. A fee is income only after
`finalPackageReleasedAt` of governance. Credit notes, write-offs and refunds go through `BillingAdjustment`; nothing else
creates a `BillingCreditNote`. Test: `apps/api/tests/invoice-income-ui.integration.ts`.
