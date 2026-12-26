# Release notes

Newest first. Nothing here was deployed by the project. Installing a release is the firm's decision
([checklist](guides/09-release-checklist.md)).

## 2026-12-26

- **File storage** (Administration) shows where the documents are and ends uploads that were never finished. It does not move files.
- **Second SharePoint archive** (Administration): enter the library for archive copies, let AuditSphere check it with Microsoft, and choose it with a staff
  group for each client. It works beside the library for the daily work and does not change it. The page of an archive prepares the list of files with
  their checksums. The copy itself is made by hand.

Migration `202612260001` adds the archive library and its checks. Run `db:grants` after it. An earlier release does not see them and changes nothing.

## 2026-12-25

- **The menu shows every area you can work in:** clients and leads, resources, accounting, group accounts, reviews, finance and time, the libraries
  and administration. Before, most pages could only be reached through a link or their address.
- **Tasks work on screen.** My work shows your tasks at once. On a task you complete it, give it to somebody else, change the due date, pause,
  cancel or reopen it, and read its history. Managers add tasks on the engagement page.
- **Tasks with a condition:** a template step such as "only for listed clients" becomes a task. If it does not apply, one manager cancels it
  with a reason and a second one confirms it.
- **The engagement page leads to the accounts:** financial package, specialist schedule and analytical review. They had no link before.
  Team members see the tasks of the engagement there.
- **Accounting periods of a client can be activated, closed and reopened** on the page of the period. A Partner closes and reopens. A closed period
  can be rolled forward to the next year or restated; both pages did not work before.
- **My work lists the working papers that wait for your review**, over all engagements.
- **A finding names its working papers** with the exact version, and the archive contains the findings.
- Statement lines lead to their analytical review and to fieldwork.
- **Setup check:** `bun run setup:check` tries every service that the settings name and says in plain words what to repair. A wrong
  configuration is reported completely, not one error at a time. `bun run setup` prepares a local installation in one step.
- The Administration page starts with what needs attention.
- When something is refused, the page says which condition is missing. Pages show words instead of internal codes, and the activity trail of a
  file names people.

Migration `202612250001` lets conditional steps become tasks. An earlier release still reads the data, but refuses such plans.
Migration `202612250002` adds the working papers of a finding. Run `db:grants` after it.

## 2026-12-24

**For the firm**

- **Settings centre:** 31 business rules change in the application, per firm, service or engagement
  ([guide](guides/16-settings.md)). A checklist shows what the firm still has to fill in.
- **Staff grades** are recorded under Users & Access.
- **Automatic invoice drafts** are switched on and off by a Partner.
- A Partner can send work back to fieldwork when the plan changed, and withdraw a report before it is delivered.
- Reports are signed with the Partner's own certificate. The release of the report drafts the balance invoice.
- VAT and ledger accounts are dated settings. Fees become income on release. A Partner approves credits and refunds.
- Client contacts have their own login with a code from their phone. A client with two open audits chooses between them.
- Access rights are reviewed every quarter. The Partner records where client data is kept, and the engagement letter says so.
- Closed files are read-only. Staff open only the engagements they are assigned to.
- Foreign subsidiaries keep their translation reserve from year to year.

- **One audit runs from the enquiry to the closed file** without help from a developer. Every place on the team brings the rights its work
  needs, and the staffed manager reviews. A panel on the engagement shows the stage and records the next step.
- **Representation letter:** a suggested text, sharing in the portal, the signed copy and its check. The Partner can sign the report only
  after the client approved the statements and the letter is in order.
- **Client documents:** a file for a request is accepted as evidence or sent back with a reason. Staff receive it, and a signed letter, only after
  a clean virus scan.
- **Samples** of ledger entries: monetary unit, systematic and in groups, with results, projection and review.
- **Final documents:** the client downloads report, statements, management letter, representation letter, correspondence and fee note as PDF and
  Word files. The archive also holds the working papers.
- **Review memorandum:** risks, adjustments, differences, samples and confirmations are collected by the application, with links to the evidence.
- **Invoices** can be downloaded as a Word file. Inventory that others hold can be confirmed.
- **Less typing:** suggested statement lines, a chart taken over from the trial balance and a ready-made statement layout.
- A Partner approves the **client portal terms** in the application. Administrators give people the role Partner, manager or finance.

**For the operator**

- The API serves the interfaces when `WEB_ROOT` is set. The container image sets it. The earlier workspace moved to `/workspace`.
- `db:grants` applies the database rights on a server. The Microsoft 365 setup needs the separate login `auditsphere_setup`
  ([how](EXTERNAL-CONFIGURATION.md#changing-the-microsoft-365-setup)).
- Migrations up to `202612240023`, then `db:grants`. Name the proxy in `TRUSTED_PROXIES`, or everyone shares one request limit.
- Engagements that already run: take each team member off the engagement and put them on it again, so that they get the new rights. Follow
  [Updating an installation that already runs](EXTERNAL-CONFIGURATION.md#updating-an-installation-that-already-runs).

**Known limits:** the suggested letter, the portal terms and the report wording still need a reader with the right qualification. Live
Microsoft 365, e-mail, the certificate provider and the firm's own servers are not tested
([what is missing](EXTERNAL-CONFIGURATION.md)).
