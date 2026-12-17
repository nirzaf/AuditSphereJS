# Linked sales and purchase credit notes: submit and return

The twelve original sales and purchase credit-note operation identities now have a bounded target. The operation matrix measures route presence, not release parity. This stage is for internal review, not credit issuance or a financial posting.

## What is retained

- The current native client period, chart, posted invoice submission, independent approval and original open item must agree. Only linked, manual, untaxed originals are eligible. Exact positive six-place amounts refer to actual invoice line numbers. Purchase account, supplier and payable role must also match. Declared manual evidence is not a verified external receipt.
- A scoped maker can preview, submit and recover a command. The journal has its own immutable identity, numbered lines and opposite control side derived from the retained original. A different authorized reviewer can review and return it. A changed command, digest, role or actor must not replay a prior success.
- Apply migration 141 and use the local role provisioner. No user grants are seeded. In addition to current native bookkeeping and underlying invoice authorities, the acting staff member needs the corresponding client-wide credit submit or review grant. An engagement-only grant does not suffice.
- A return does not reduce the customer's receivable, the supplier's payable or the amount available for another review. No general-ledger, payment, allocation, provider, invoice issuance or unlinked-credit workflow is enabled by this stage.

## Reproduce with synthetic data

Use the disposable PostgreSQL client-acceptance integration suite after building the staff app. Set `RUN_NATIVE_CREDIT_BROWSER=1` for the two-party Chromium journey in `scripts/parity/native-credit-notes.live.ts`. The fixture provides its own loopback server and separate staff sessions. It checks both sides, lost acknowledgements recovered by read only, pending and returned history, immutable origin and signed journal rows, and unchanged ledger and open-item reconciliation. The separate native invoice browser journey remains supported. Migration/role restore, server and UI builds, focused Angular tests and the contract and unit checks must pass before promotion.

For rollback, withhold the two new staff permissions and serve the previous compatible application. Preserve the additive migration, submitted rows, returned evidence, command keys and receipts. Do not restore an older database over subsequent accounting history.
