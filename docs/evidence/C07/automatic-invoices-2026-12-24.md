# Automatic fee invoice drafts are switched on in the application

Date: 2026-12-24. Decision: [D33](../../decisions/D33-delegated-product-choices.md). Deviation D-P83, on top of D-P16 and D-P22.

- A firm-wide Partner switches the drafts on under Invoice accounting and names a firm-wide finance manager. Any firm-wide Partner
  switches them off. Each order has a reason and stays in the history.
- The worker asks before each pass which firms want drafts. No restart is needed.
- Drafts only: Finance reviews, posts and sends every invoice. If the finance manager or the approving Partner loses the right,
  nothing is drafted and the page says so.
- A firm without an order still follows `AUTOMATIC_FEE_INVOICES_*`, so earlier installations keep working.

Evidence: `apps/api/tests/automatic-invoices-ui.integration.ts` (rights, refusals, drafting after an accepted letter, lost right,
switching off, Chromium at 1440 and 390 px), `apps/api/tests/fee-payments-ui.integration.ts` (server variables),
`apps/ui/src/app/features/finance/automatic-invoices.spec.ts`.

Migration `202612240016_fee_invoice_standing_order`. Rollback: revert the code and set the variables if drafts are still wanted.
