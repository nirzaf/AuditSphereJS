# Settings centre and firm setup

Date: 2026-12-24. Decision: [D33](../../decisions/D33-delegated-product-choices.md). Deviations D-P80 and D-P81.
Guide with every setting, its limits and reason: [16-settings.md](../../guides/16-settings.md).

## What it does

- One page for 30 business rules, and links to 22 settings that have a screen of their own. Both can be searched.
- Order: engagement, service, firm, recommended value. The API, the worker and the screens read the same values.
- Partners approve audit, quality and planning rules; administrators approve sign-in rules; an Engagement Partner approves the
  rules of their own engagement until the report is released.
- Every approval needs a reason, starts now or later, and stays in the history. Going back to an earlier version, restoring the
  recommended values and importing are approvals too.
- Values outside the requirements are refused by the server and by PostgreSQL. So are approvals that are dated back, out of order,
  changed or deleted.
- The checklist shows thirteen items that the firm fills in before live use.

## Rules that now come from the settings

Materiality ranges, target day for closing the file, years files are kept, break of a former Partner, fee share for a quality
review, time to upload a signed report, warnings of the audit schedule, reminders, renewals, weekly planning limit, length of
staff and client sign-ins, sign-in and reset links, identity confirmation before signing, and wrong sign-in codes.

## Evidence

- `apps/api/tests/firm-settings-ui.integration.ts`: rights, each limit, precedence, delayed start, no restart, history, database
  guards, and the page in Chromium at 1440 and 390 px with export, import and going back.
- `packages/server/tests/firm-settings.test.ts`: recommended values within limits, the same limits in the database, the guide.
- `tests/materiality-persistence.integration.ts`, `apps/api/tests/quality-partner-ui.integration.ts`,
  `tests/compliance-archive-deadline.integration.ts`, `packages/server/tests/archive-assembly-clock.test.ts`: the rules in use.
- `apps/ui/src/app/features/settings/settings-centre.spec.ts`.

## Staff grades

A person needs the grade Engagement Partner to lead an engagement, approve its plan and sign its report. The only screen for it
was in the earlier workspace and asked for an engagement first, so a new firm could not start. A firm-wide administrator now
records grades under Users & Access: from today or a later day, only with the role that goes with it, and with every earlier
grade kept. Administrators have no grade, so nobody records their own.

Evidence: `apps/api/tests/staff-grades-ui.integration.ts` (rights, refusals, later start and end, the Partner's authority over
one engagement, Chromium at 1440 and 390 px) and `apps/ui/src/app/features/admin/staff-grades.spec.ts`. No migration.

## Limits

- The checklist shows that an item exists, not that it is right. It does not replace a sign-off.
- Files are never deleted automatically, so the years kept are shown and not enforced.
- 45 days and 15% are the firm's own figures and still need its confirmation.
- In an installation with several firms the strictest sign-in rule counts for everybody, because people sign in before a firm is
  chosen.

Migration `202612240015_firm_settings`. Rollback: revert the code. The tables can stay; the earlier code uses the recommended values,
so a firm with stricter rules falls back to them.
