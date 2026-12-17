# Independent approval of linked credit notes

Extends the existing sales and purchase credit-note review operations. This increases behavior coverage, not the number of mapped paths. It does not enable external issuance, payments or settlement.

## Preconditions and effects

- Keep the normal native bookkeeping feature gate. Credit approval additionally requires `AUDITSPHERE_NATIVE_CREDIT_POSTING_ENABLED=true` and the unseeded `NATIVE_CREDIT_APPROVE` permission as well as the underlying current review, write and staff authorities. The scoped reviewer cannot be the maker. Apply migration 142 after 141 with the existing API provisioner. Never give the application role direct write access to the command registry or credit principal.
- The database serializes a credit decision against the same client used by native journal and invoice posting. Before approval it recomputes the review digest from the retained submitted journal, original invoice approval, true control accounts, current authorization and prior approved credits against the original lines. Returned credits do not consume capacity. A purchase duplicate warning requires an explicit resolution.
- Approval preserves the invoice face amount. It appends an independently posted credit journal, dated opposite control movement and a **separate** positive credit principal. Receivables count the sales credit negatively; payables count the supplier debit negatively. A credit is neither an invoice nor evidence of collection.
- The ledger uses the shared posting sequence and respects the previous high-water token. The balance and control reports include only records visible at the accounting-date cutoff. This is not an invoice settlement, external transfer or imported opening-item report.

## Synthetic acceptance

Use the disposable PostgreSQL client-acceptance suite. For the built Chromium approval journey set both `RUN_NATIVE_CREDIT_BROWSER=1` and `RUN_NATIVE_CREDIT_APPROVAL_BROWSER=1` in that test harness. The ordinary credit browser flag alone continues to exercise the return journey. The separate approval switch is set and restored only inside the authorized fixture.

The direct fixture starts with an invoice on each side at 12.500000. A 1.250001 linked credit leaves a signed control balance of 11.249999 and two open items on each side. It checks zero difference, the unchanged earlier cutoff and posting token, unchanged invoice principals, stale and self-review refusals and exact receipt replay. Browser data uses separate reviewed credits. Migration/role restore, Angular contracts, builds, static boundaries, API contract checks and unit tests accompany the fixture.

Roll back new approvals by disabling the posting switch and withdrawing the new grant. Preserve the additive schema and read projections, recorded postings, principals, actor receipts and prior history. Do not deploy an older reader that would omit posted credits.
