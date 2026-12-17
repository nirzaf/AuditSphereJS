# Staff-recorded manual settlement drafts

Staff can record the details of a customer receipt or supplier payment the staff member says has already happened. This records an internal, unposted journal draft. It does not contact a bank, verify an evidence reference, move money, settle an invoice, post to the ledger or create an allocation.

## Scope and controls

The four client-scoped operations are options by posting date and source kind, preview, reviewed draft creation, and lookup of a retained command by its original actor. The native bookkeeping gate, first native reporting period, current mandate and staff seat, wide FIELDWORK_WRITE and NATIVE_MANUAL_SETTLEMENT_DRAFT are required. No grant is seeded. Both POST requests validate the staff session and CSRF. The preview returns its digest and X-AuditSphere-Intent-Hash. The reviewed request binds the same command, date, period, party, cash account, description, amount and references. Missing acknowledgements use a read-only command lookup; the interface does not silently resend a write.

The database derives and retains the exact chart, independently approved control designation, counterparty and two fixed-six journal lines. Customer receipts debit a non-control asset account and credit receivables. Supplier payments debit payables and credit that asset account. The client lock and journal number reservation also guard collisions with ordinary journals, invoices and credit notes. The ordinary journal ban on manual control postings is unchanged. Draft lines and origin are immutable. Review, posting and invalidation of these settlement drafts are outside this slice.

## Synthetic verification

The local PostgreSQL migration and restore rehearsal and client-acceptance HTTP fixture cover both directions, duplicate/replay checks, wrong actor, denied access, current grants, the signed preview and retained lines. They verify that the existing ledger and open-item balances do not change. RUN_NATIVE_MANUAL_SETTLEMENT_BROWSER=1 adds the built Angular journey in Chromium, dropping the first save acknowledgement after commit and recovering the exact receipt and two lines before proceeding. This is synthetic local evidence, not a hosted backend release or evidence of a real payment.
