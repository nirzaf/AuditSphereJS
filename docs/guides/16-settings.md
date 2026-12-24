# Settings

Administrators and Partners change business rules in the application: **Administration, Settings**
(`/app/administration/settings`). No developer, database change or restart is needed. This guide is for the people who do it and
for developers who add a setting. Decision: [D33](../decisions/D33-delegated-product-choices.md), deviation D-P80 in
[the parity register](../parity/README.md).

## How it works

- **Recommended values apply from the start.** A fresh installation needs no settings.
- **The narrowest value counts:** engagement, then service, then firm, then the recommended value. There are no branches in this
  application, so there is no branch level.
- **Limits come from the requirements.** A rule can be made stricter, never looser. The server and PostgreSQL both check this.
- **Changes are approved,** with a reason, now or from a later day. Nothing can be dated back.
- **Work already done keeps its rules.** A materiality calculation follows the rules of the moment it was made. Signed reports and
  closed files never change.
- **History is complete.** Every approval stays, with the values before and after. "Use these values" brings an earlier version
  back as a new approval.
- **Copying:** the export holds values of the firm and its services, no person, client, password or key. An import is reviewed
  and approved like any other change.

The page starts with **Firm setup**: what still has to be filled in before live use, and where.

## Business rules

<!-- settings:start -->

### Materiality

Approved by a firm-wide Partner, or for one engagement by its Engagement Partner.

| Setting | Recommended | Allowed | Where | What it does | Why this value |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Overall materiality from revenue: lowest | 0.5 % | 0.5 to 2 | firm, service, engagement | The lowest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Overall materiality from revenue: highest | 2 % | 0.5 to 2 | firm, service, engagement | The highest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Overall materiality from profit before tax: lowest | 5 % | 5 to 10 | firm, service, engagement | The lowest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Overall materiality from profit before tax: highest | 10 % | 5 to 10 | firm, service, engagement | The highest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Overall materiality from total assets: lowest | 0.5 % | 0.5 to 1 | firm, service, engagement | The lowest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Overall materiality from total assets: highest | 1 % | 0.5 to 1 | firm, service, engagement | The highest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Overall materiality from net assets: lowest | 1 % | 1 to 2 | firm, service, engagement | The lowest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Overall materiality from net assets: highest | 2 % | 1 to 2 | firm, service, engagement | The highest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Performance materiality, of overall: lowest | 50 % | 50 to 75 | firm, service, engagement | The lowest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Performance materiality, of overall: highest | 75 % | 50 to 75 | firm, service, engagement | The highest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Clearly trivial, of overall: lowest | 3 % | 3 to 5 | firm, service, engagement | The lowest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |
| Clearly trivial, of overall: highest | 5 % | 3 to 5 | firm, service, engagement | The highest percentage the team may choose. New calculations must stay within it. Calculations made before keep the values of their day. | Range of the approved requirements (section 4.2.4). |

### Quality and audit files

Approved by a firm-wide Partner, or for one engagement by its Engagement Partner.

| Setting | Recommended | Allowed | Where | What it does | Why this value |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Day by which the team should close the file | 45 days after the report | 1 to 60 | firm, service, engagement | A reminder on the completion page. The file closes by itself after 60 days. Open files show the new date at once. | Leaves 15 days for corrections before the 60-day limit of ISA 230. |
| How long audit files are kept | 10 years | 10 to 50 | firm | Shown on every closed file. AuditSphere never deletes a file by itself. The text on closed files changes at once. | Adopted by the firm on 2026-12-23 (R23-D02). |
| Break before a former Partner may review the client | 2 years | 2 to 10 | firm | A former Engagement Partner cannot be the quality reviewer of the same client before it ends. Counts at once, also for reviewers already appointed. | Adopted by the firm on 2026-12-23 (R23-D09) and the minimum of ISQM 2. |
| Share of all fees from one client that needs a quality review | 15 % | 1 to 15 | firm | The quality Partner checks it when deciding on a quality review. Shown with the next decision. | Adopted by the firm on 2026-12-23 (R23-D09). |
| People needed to accept a client | 1 people | 1 to 2 | firm | With 2, the Partner who accepts a client has answered no question of the evaluation. Somebody else fills it in. Counts for the next decision. | The requirements ask for the decision of a Partner. A firm with several Partners or managers should choose 2. |
| Time to upload a report after signing it | 24 hours | 1 to 24 | firm | An older signature is refused, so the report has to be signed again. Counts for the next upload. | One working day is enough, and an old signature may cover changed facts. |

### Planning and reminders

Approved by a firm-wide Partner, or for one engagement by its Engagement Partner.

| Setting | Recommended | Allowed | Where | What it does | Why this value |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Shortest fieldwork without a warning | 14 days | 1 to 120 | firm, service | A shorter plan needs a written reason. Counts for the next saved schedule. | Default of the original system. |
| Shortest review without a warning | 7 days | 1 to 60 | firm, service | Days between the draft and the final report. A shorter plan needs a written reason. Counts for the next saved schedule. | Default of the original system. |
| Shortest time before the filing date without a warning | 5 days | 1 to 60 | firm, service | Days between the final report and the statutory filing date. Counts for the next saved schedule. | Default of the original system. |
| How early a task or milestone is shown as due soon | 7 days | 1 to 60 | firm, service | Reminders on the engagement page. Reminders change at once. | One week gives time to act. |
| How early a yearly engagement appears for renewal | 90 days | 30 to 365 | firm | The list of renewals in the opportunity pipeline. The list changes at once. | Three months cover acceptance, proposal and letter. |
| Most hours a person can be planned in a week | 80 hours | 20 to 80 | firm | Limits capacity and planned hours per person. Counts for new plans. Saved plans stay. | Technical limit of the original system. Set it lower to protect the team. |

### Sign-in and security

Approved by a firm-wide administrator.

| Setting | Recommended | Allowed | Where | What it does | Why this value |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Staff sign-in lasts | 8 hours | 1 to 8 | firm | Afterwards the person signs in again. Counts from the next sign-in. | One working day. |
| Client sign-in lasts | 8 hours | 1 to 8 | firm | Afterwards the contact signs in again. Counts from the next sign-in. | One working day. |
| A client sign-in link works for | 7 days | 1 to 7 | firm | The first link a client contact gets by e-mail. Counts for new links. | Covers a week of absence. |
| A password reset link works for | 30 minutes | 5 to 30 | firm | Afterwards the contact asks for a new one. Counts for new links. | Short, because the link opens the account. |
| A Partner confirms their identity again after | 15 minutes | 1 to 15 | firm | Multi-factor sign-in before a report is signed. Counts at once. | Adopted by the firm on 2026-12-23 (R23-D06). |
| Wrong sign-in codes before a pause | 5 codes | 3 to 5 | firm | Codes from the sign-in app of a client contact. Counts at once. | Allows for typing mistakes and stops guessing. |
| Pause after too many wrong codes | 15 minutes | 15 to 240 | firm | No code counts during the pause. Counts at once. | Makes guessing useless without locking people out for a day. |

<!-- settings:end -->

## Settings with a screen of their own

| Setting | Where | Approved by |
| :--- | :--- | :--- |
| Letterhead, logo, document texts | Commercial settings | Partner |
| Place where client data is kept | Commercial settings | Partner |
| Certificate providers and signing Partners | Commercial settings | Partner, confirmed by a second person |
| Fee limits, largest discount, validity of quotations | Commercial settings | A second Partner |
| Who approves discounts and special terms | Commercial settings | Partner |
| Scores and thresholds of client acceptance | The acceptance questionnaire of a client | Another Partner than the author |
| Audit programmes and procedures | Audit program library | Partner, independent review |
| Document templates | Document templates, in the earlier workspace at `/workspace` | An independent approver |
| Task lists, evidence and due dates | Workflow templates | Independent reviewer |
| Reminders | Reminder rules | Independent reviewer |
| Charge-out rates | Charge-out rates | A second person |
| VAT rate and ledger accounts of invoices | Invoice accounting | Finance records, a Partner confirms |
| Automatic fee invoice drafts, on or off | Invoice accounting | Partner, in the name of a finance manager |
| Terms of the client portal | Commercial settings | Partner, after a lawyer read them |
| Roles and rights of staff, end of all access | Users & Access | Administrator |
| Overhead and targets in practice reports | Practice reporting | A second person |
| Currencies, rates and policies | FX rates and policies | A second person |
| Staff grades: Engagement Partner, manager and others | Users and access | Administrator |
| Users, roles and rights | Users and access | Administrator, reviewed every quarter |
| Microsoft 365 | Microsoft tenant connection | Administrator, while the operator has opened setup |

## What cannot be changed, and why

| Rule | Reason |
| :--- | :--- |
| A file closes 60 days after the report | ISA 230 and section 4.4.3 of the requirements. Set an earlier target instead |
| Advance invoice of 50% | Sections 4.1.2 and 4.1.5 of the requirements |
| Four-eyes checks, audit trail, posted journals, closed files | Mandatory controls |
| Rounding of materiality by at most 5% | Section 4.2.4 of the requirements |
| Doha time | Adopted by the firm (R23-D02). Deadlines depend on it |
| English | Screens, letters and reports exist in English only. Another language needs translated legal documents |
| Quarterly access review | Adopted by the firm (R23-D08) |
| Passwords, keys and server addresses | They stay in the secret store of the server and never in the database ([External configuration](../EXTERNAL-CONFIGURATION.md)) |

## Adding a setting

1. Add it to `packages/server/src/platform/settings-catalogue.ts` with limits, a recommended value and a reason.
2. Add the same limits to `FirmSettingLimit` in a new migration. A unit test compares the two.
3. Read it where the rule applies: `settingsAt`, `engagementSettingsAt`, or `securitySetting` before a firm is known.
4. Run `bun scripts/settings-reference.ts` and test the recommended and a changed value.
