# R23-D08: access rights are checked every quarter

Adopted rule: "Access rights are checked every quarter."

## What was missing

Users & Access could show one client's rights for an offboarding review. Nobody was
asked to look at everybody's rights, and nothing recorded that somebody had.

## What is there now

- **Quarterly access review** under Administration lists every person who has a right in
  the firm: staff with their firm, client and engagement rights and their place in each
  team, and client contacts with the engagements they can open. Disabled accounts stay on
  the list while they keep rights, because those return when the account is enabled.
- An administrator takes away what is not needed, then confirms the rest person by person.
  Nobody confirms their own rights: another administrator does.
- A confirmation holds the exact rights that were shown. When the person gains a right
  later in the quarter, the confirmation no longer counts. A right that ends changes
  nothing.
- When nobody is left, the administrator writes down who checked the rights inside
  Microsoft 365 and completes the review. The application cannot see rights that were given
  directly there.
- The Administration page shows how far the review is and when it is due: the last day of
  the quarter in Qatar. A quarter that ended without a review stays visible as not
  completed. The first full quarter under the rule is quarter 1 of 2027.
- The database accepts no change to a confirmation or a completed review, for any login.

## Files

- Migration `202612240008_access_review`: `AccessReviewConfirmation`, `AccessReview` and
  the trigger that keeps them. The API login may read and add rows.
- `modules/microsoft365/access-review.ts` and `access-review-controller.ts`:
  `GET /api/ui/administration/access-review`, `POST …/confirm`, `POST …/complete`.
- `features/admin/access-review.ts`: the page and the notice on the Administration page.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `access-review-ui.integration`, through the complete application with a real engagement team and a client login: who is listed, a partner refused, own rights refused, changed rights refused, a gained and an ended right, a disabled account, two administrators | pass |
| The same suite: a second completion, a change by the database owner, a person confirming themselves, and a wrong quarter are refused | pass |
| The quarter changes at midnight in Doha, and quarters without a review stay listed | pass |
| The page in Chromium at 1440 and 390 px: confirm the last person, complete the review | pass, no failed request |
| `access-review.spec` | 3 of 3 |

## Limits and questions

- The firm needs two administrators to complete a review.
- Nobody is reminded by e-mail, and nothing is blocked when a quarter passes without a
  review. The rule asks for neither.
- The check inside Microsoft 365 is a statement by the administrator, not a measurement.
- Rollback: the previous release ignores the new tables.
