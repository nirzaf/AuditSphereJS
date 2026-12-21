# T143 · Scope Practice Analytics settlements to invoices on the selected page

The pinned [AuditSphere analytics query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/FirmOperationsServices.cs#L246-L290) groups three movement populations for the selected invoices: applied receipts, approved reversals of those allocations, and credits. These are engagement-to-date, not limited to the work-date filter. Each engagement receives its posted share of billed and collected amounts; this is not recognized revenue.

Previously the API behind the JS analytics browser view transferred all approved reversal rows for the firm whenever the page had any invoice, then discarded unrelated reversals in the application. PostgreSQL now returns at most one summary per selected invoice. The three aggregates remain independent so two reversals of one allocation do not multiply the receipt. Pending reversals do not count. Existing approvals, firm scope, credit and collection calculations, currency/precision, publication and work-date logic remain unchanged.

The signed-in PostgreSQL fixture posts a QAR 600 shared invoice with QAR 450 and QAR 150 lines. Receipt allocations of 10.000007 and 6.000005, approved reversals of 1.000001 and 2.000003 against the same allocation, and a credit of 8.000008 leave QAR 13.000008 net collected on that invoice. The two engagement shares are QAR 9.750006 and QAR 3.250002. A separate QAR 4 receipt on the historical engagement’s own invoice belongs only to that engagement. The fixture verifies equal outcomes on the full signed-in report and on separate cursor pages, with no June time added by the August financial activity.

`bun --bun run verify:task -- T143` passed on Bun 1.5.0 with disposable PostgreSQL 18.6 (44.16 s), including both finance integration suites, contract/OpenAPI checks, and 12 Angular analytics tests.

This is local behavior/transfer-bound evidence, not a production benchmark, professional approval, new acceptance scenario or deployment. Source comparison is against the pinned code, not an independently executed .NET run.
