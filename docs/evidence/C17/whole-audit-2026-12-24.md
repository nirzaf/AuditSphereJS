# One audit from the enquiry to the closed file

Date: 2026-12-24. Decision: [D33](../../decisions/D33-delegated-product-choices.md), D-P88 to D-P107. It continues
[what a live installation needs](../C02/live-installation-2026-12-24.md).

## Why

Many suites insert users, rights, approvals and letters directly into the database. They prove single rules, but not that a
firm can do an audit with the application. So one audit was walked through the real routes. Every step that worked only with
inserted records was changed until the walk reached the closed file.

## What the walk found, and what changed

| Found | Changed |
| :--- | :--- |
| A place on the team brought too few rights, and only a Partner could review | Every level brings what its work needs. The staffed manager reviews |
| The representation letter existed only for a test cohort | A page for the team, a page for the client, and the check of the signed copy with a way back |
| The report could be signed without approved statements and without the signed letter | Both are checked at signing, at authorization and at release. This corrects the claim in line 122 of the [checklist](../../parity/requirements-html-checklist.md) |
| A company without other comprehensive income or investments could not finish its statements | A stated zero is enough |
| No screen for the steps to the Partner, to the authorized report and to the final package | A reviewed decision in the Workflow panel |
| Stage and progress ended with the first trial balance | All eleven stages, with the open evidence |
| The Partner was asked for a manifest file that nothing provided | The page reads it from the server and shows its contents |
| The whole office shared one request limit | One budget per signed-in person |
| Statement lines only in the earlier workspace; mapping by typed codes | A page with a suggested list that a second person approves, and a choice by name |
| Chart of accounts and statement layout typed line by line | Taken over from the trial balance, and a ready-made layout from the mapping |
| The plan approval was missing without a reason | The Partner reads what is still open |
| The fieldwork page led neither to the procedures nor to six other pages | It leads to all of them |
| A client's document could be uploaded, but never accepted or returned | The named reviewer decides. An accepted file is scanned, stored and filed |
| Sampling existed only as a calculation | A page draws, tests and reviews samples of ledger entries |
| The client's final bundle held technical data files, and the archive only four released files | Readable documents, and an archive with the working papers |

## Checks

`apps/api/tests/whole-audit.integration.ts` is the permanent form of the walk. It starts with an enquiry and ends when the Partner
closes the file: team, books, mapping, plan, 165 procedures, statements as PDF, Word and Excel, manager review, clearance, letter,
signature, balance invoice, release and the client's download. A bank statement with a test virus is refused, sent back, replaced and accepted. It uses the rights that the application gave to each person, the
deployed database logins, and Chromium for the new screens at 1440 and 390 px. It also checks the refusals on the way: a senior
cannot decide, a manager cannot accept the signed letter, and the report waits for statements and letter.

## Limits

- The shared fixture still inserts what a firm has before its first client: the firm and its first administrator, letterhead, rate card,
  place of the data, the Partner's certificate, the lead and the evidence files of the acceptance questions. Other suites cover their screens.
- The signed letter is checked by a person. The application neither verifies a signature nor scans the PDF for malware.
- A document for a request is scanned when the reviewer accepts it. The reviewer may open it before that, so office computers need
  their own protection. The suite uses a scanner and an object store on the same machine, not ClamAV or SharePoint.
- The report carries the image of the signature. A certificate still needs the provider (R23-D06).
- Nobody outside the project has read the suggested letter. An audit Partner must do that before the first use.
- Microsoft 365 and e-mail are not part of the walk.

## Rollback

Migration `202612240018` widens rules and adds one table. `202612240019` to `202612240023` add tables, two columns and one confirmation area. An earlier release works with it, but refuses again what it refused
before. Letters that were prepared stay readable.
