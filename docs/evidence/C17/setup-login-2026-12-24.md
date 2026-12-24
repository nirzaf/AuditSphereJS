# Lifecycle A: installation and Microsoft 365 setup with real database rights

Date: 2026-12-24. Decision: [D33](../../decisions/D33-delegated-product-choices.md).

## The gaps

- No deployed database login could save the first installation or any change to the Microsoft 365 setup. The tests hid it: they
  ran these screens with the owner's rights.
- With the everyday login, nobody could register where a client's archive copies go, or request a copy. The check locks setup
  records, which that login may not do.
- `db:roles` refuses every database that is not local, so a server had no supported way to get the rights.

## What it does now

- `auditsphere_setup` is a separate database login for setup changes. `db:grants` applies the rights on a server, and opens and
  closes this login. See [Changing the Microsoft 365 setup](../../EXTERNAL-CONFIGURATION.md#changing-the-microsoft-365-setup).
- With the everyday login a setup change answers 400 `setup.operator-required` and says to ask the operator, on the
  installation page too. Before, it was a server error.
- Migration `202612240014` gives the everyday login one function that locks the two setup records for archive copies.

## Evidence

- `m365-installation-bootstrap`, `m365-tenant-connection`, `m365-selected-resources` and `admin-m365-pbc-records-copies-ui`:
  setup routes with the setup login; directory, groups, operations, file storage and archive copies with the everyday login.
- `login-table-rights.integration.ts`: the setup login holds every right the everyday login lacks for setup; the wrong database
  is refused; new logins cannot connect; opening, closing and ended connections; no deletion; an administrative login is refused.
- `scripts/parity/rehearse-upgrade.ts`: only the API login may use the new function.

## Limits

- Microsoft's answers are simulated. Lifecycle A stays partial until a live tenant confirms it.

Rollback: revert the code. The function can stay. Close the setup login with `--setup closed`.
