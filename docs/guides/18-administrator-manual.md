# Administrator manual

For the people who run AuditSphere in the firm. Technical installation is in
[External configuration](../EXTERNAL-CONFIGURATION.md). The work of auditors, Partners and finance is in the
[user guide](19-user-guide.md).

## Two kinds of administrator

- The **firm administrator** works in the application: people, rights, client logins, access reviews and sign-in rules. This role
  has no say in client work, fees or reports.
- The **operator** works on the server: installation, updates, backups and secrets. The operator opens the Microsoft 365 setup
  when the firm administrator needs to change it.

## First days of a new firm

Open **Administration, Settings**. The checklist at the top shows what is missing and where it is filled in. A good order is:

1. **Bind people** in Users & Access and assign roles. Give each right only as wide as needed: firm, client or engagement.
2. **Record staff grades** in the same place. Only a person with the grade Engagement Partner can lead an engagement and sign its
   report.
3. **Name a second administrator and a second Partner.** Many steps need two people, and nobody confirms their own rights.
4. **Name the quality Partner:** assign one Partner the role Quality Partner for the whole firm. They
   should not lead the engagements they decide on.
5. A Partner fills in **Commercial settings**: letterhead, pricing limits, where client data is kept, certificate providers.
6. Finance records the finance profile, the VAT rate and the ledger accounts. A Partner confirms them.
7. A Partner reads and approves the **client portal terms** in Commercial settings. A lawyer should read them first. Without them no client
   can use the portal.
8. A manager prepares the **statement lines** in Accounting, and a Partner approves them. Trial balances are mapped to these lines.
9. The operator connects **Microsoft 365** and switches on e-mail.

## Every day

| Task | Where |
| :--- | :--- |
| New colleague, new role, somebody leaves | Users & Access. Revoke rights on the last day. Past work keeps its name |
| A client contact needs a login or a new link | Users & Access, Client logins. The contact sets a password and connects a sign-in app on their phone |
| A client contact lost their phone | The same place: end the sign-in app, then send a new link |
| Work that got stuck: e-mail, folders, imports | Operations. It says what failed and what can be repeated safely |

## Every quarter

Open **Access review**. Confirm each person's rights or take them away, then close the quarter. Another administrator confirms
yours.

## Changing rules

All business rules are in the [settings guide](16-settings.md). Administrators approve sign-in rules. Partners approve the
others. A rule can be stricter than the requirements, never looser.

## Things the application never does by itself

- It does not delete audit files, invoices or history.
- It does not release a report, post a journal or send an invoice without a person.
- It does not change Microsoft 365 outside the approved site.

## When something goes wrong

| What you see | What to do |
| :--- | :--- |
| Nobody can sign in | Ask the operator to run `bun run setup:check` on the server. It says which service or setting is wrong |
| "The Microsoft 365 setup can only be changed while the operator has opened setup" | Ask the operator to open it ([how](../EXTERNAL-CONFIGURATION.md#changing-the-microsoft-365-setup)) |
| "The outcome is not confirmed" | Do not repeat it at once. Refresh and look whether it was saved |
| A closed file has to change | It cannot. The Engagement Partner opens a linked addendum |
| Suspected misuse of an account | Revoke the rights. Every request is checked against them, so access ends at once. Then follow [the repair runbook](../runbooks/hotfix-and-repair.md) |
