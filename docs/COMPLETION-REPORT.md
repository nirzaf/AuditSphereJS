# Completion report

Date: 2026-12-25. This report states what is built and proven in this repository, and what is not. It is written by the implementer. It is no
professional, legal or finance approval, and nothing was deployed.

## Result

| Measure | Result | Source |
| :--- | :--- | :--- |
| Requirements of `requirements.html` | 283 of 314 implemented and verified, 30 partial, 1 unverified, none missing | [Traceability register](parity/traceability/README.md) |
| Criteria of the older task list | 285 of 298 have a test, 9 are done in another way on purpose, 4 need an outside service | [Task comparison](guides/17-task-reconciliation.md) |
| One audit from the enquiry to the closed file | Runs through the real routes and screens, with the rights the application gave and the deployed database logins | [Evidence](evidence/C17/whole-audit-2026-12-24.md) |
| Pages and commands can be reached | The 592 changing commands were compared with the screens by their addresses. The old repair request for stored files has no button, because no job carries it out. The most important ones are used in one whole audit in the browser. | [Parity register](parity/README.md), D-P110 to D-P118 |
| Installation on a clean copy | Partly proven. `bun run setup` as one command stopped at `infra:up`, because the test machine may not download the mail catcher. PostgreSQL, Redis, RustFS and the virus scanner were then started by hand, and the other steps passed one by one; settings, migrations, rights and seed also passed a second time. The API then answered as ready. One uninterrupted run is still to be done on a machine that can download all images | `bun run setup:check` |
| Business rules that the firm changes itself | 31 settings with limits, history and approval | [Settings guide](guides/16-settings.md) |

The project is therefore **not finished in the sense of "100%"**. What can be built and proven in this repository is done, except for the points under
"Known limits". The rest needs the firm or an outside service.

## What the 31 open requirements need

| Needs | Requirements |
| :--- | :--- |
| Live Microsoft 365: sign-in, SharePoint, mail | AC-06, AC-46, M1-06, M2-05, M3-06, SEC-01, SEC-02, ARCH-06 |
| Purview retention and the second archive copy | AC-34, M4-08 |
| A certificate from the provider the firm chooses | M4-05 |
| A test server: load, availability, recovery, release evidence | AC-48, AC-49, AC-53, ARCH-02, OPS-01, OPS-02, OPS-03, OPS-04 |
| Decisions and signatures | D01, D03, D08 |
| Lifecycle steps that contain one of these | nine of the steps A to X |

Each item names its check in [External configuration](EXTERNAL-CONFIGURATION.md).

## Decisions made for the firm

The project owner asked for these choices. Each can be changed later.
[Delegated product choices](decisions/D33-delegated-product-choices.md) lists them with their reasons, and the
[parity register](parity/README.md) (D-P80 to D-P118) the differences from the original application.

## What people must still do

1. An Engagement Partner and the finance owner sign decision D01.
2. The firm names the quality Partner and a second administrator, and chooses the hosting place and the certificate provider.
3. A qualified audit Partner reads the report wording, the suggested representation letter, the sampling method with its projection, the wording of
   the 165 procedures and the rule for withdrawing a report (ISA 560).
4. A lawyer reads the portal terms and answers the five open questions in the
   [adoption record](decisions/R23-owner-adoption-2026-12-23.md): Law 8 of 2020 with the start of the retention period, its executive regulations,
   digital signatures, invoice triggers in the engagement letter, and the firm's own figures.
5. People of the firm try their own role, and somebody outside the project tests the security, before client data is entered.

## Known limits

- The scan of a signed representation letter is checked by a person. The application verifies no signature on it.
- Somebody who is placed on a team below their role in the firm can do the procedures, but not findings, confirmations and similar records.
- AuditSphere does not move files between storages. Documents from a trial with the local test storage must be uploaded again in live use.
- AuditSphere checks a second SharePoint library and writes the list of files for it, but does not upload them. Somebody copies them by hand. The check was only tried with a stand-in for Microsoft.
- The period of a client whose books the firm keeps itself cannot be closed. An ordinary audit client is not affected.
- The progress list can show the old stage for up to 30 seconds after a decision.
- Searching the Microsoft directory from the administrator pages is not available in production; people are bound by their identity.
- Engagements that already run need their team recorded again after the update ([steps](EXTERNAL-CONFIGURATION.md#updating-an-installation-that-already-runs)).

## Documents

[User guide](guides/19-user-guide.md), [administrator manual](guides/18-administrator-manual.md), [settings](guides/16-settings.md),
[installation and external services](EXTERNAL-CONFIGURATION.md), [architecture](guides/04-architecture-contract.md),
[urgent fixes](runbooks/hotfix-and-repair.md), [release notes](RELEASE-NOTES.md), [release checklist](guides/09-release-checklist.md).
