# R23-D08: client data stays in Qatar, or the Partner approves and the letter says so

Adopted rule: "Data stays in Qatar where possible. If it leaves, the partner approves
and the engagement letter tells the client." The same decision sets the operating
targets.

## What was missing

Nothing in the application said where client data is kept. No Partner approval was
recorded, and no engagement letter mentioned it.

## What is there now

- **Where client data is kept** on the Commercial settings page. A firm-wide Partner
  records the place and who keeps the data there. Outside Qatar a reason is required.
- No engagement letter can be written until a place is recorded.
- When data is kept outside Qatar, every new letter and every amended letter has the
  section "Where your information is kept" with the place, the provider and the Partner's
  approval. When all of it stays in Qatar the letter says nothing.
- When the place changes, the page lists the clients with an open engagement whose letter
  says something else, with a link to each. An accepted letter can then be amended without
  changing any other term, and goes through the usual authorization, dispatch and client
  acceptance.
- Every approval stays. The database accepts no change to one, for any login, and none for
  a place outside Qatar without a reason. Each letter records the place it was written under.

The operating targets are recorded as adopted in
[the capacity and recovery plan](../../guides/12-performance-and-recovery-targets.md) and in
[the staging steps](../../EXTERNAL-CONFIGURATION.md#6-staging-environment): 25 staff and
20 client users, 99.5% availability a month, 15 minutes of data loss, 4 hours to recover.

## Files

- Migration `202612240009_client_data_place`: `ClientDataPlace`, its trigger, and
  `clientDataPlaceId` on `CommercialDocument`. The API login may read and add rows.
- `modules/commercial/client-data-place.ts` and `client-data-place-controller.ts`:
  `GET` and `POST /api/ui/commercial-settings/data-place`.
- `commercial-documents-ui.ts` (letter and amendment), `onboarding-readiness.ts`.
- `features/commercial/data-place.ts`, `letter-amendment.ts`, `documents.ts`.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `client-data-place-ui.integration`, through the complete application with an activated engagement: approval in Chromium, the client listed, the amended letter's own text, the list empty again | pass |
| The same suite: finance staff and an administrator refused, no reason, no approval, an outdated page, a change by the database owner | refused |
| `engagement-letter-ui.integration`: no letter before a place is recorded, and nothing about it in the letter when data stays in Qatar | pass |
| The page in Chromium at 1440 and 390 px | pass, no failed request |

## Limits and questions

- The firm still has to say where its data will be hosted. The first Partner to open the
  page after the update records it; until then no new letter can be written.
- The application records the place. It cannot measure where a provider keeps its copies.
- A letter that is not accepted yet cannot be amended. The page lists its client, and the
  letter is amended once it is accepted.
- The targets are not proven. Load, availability and a timed recovery need the staging
  environment, which does not exist yet.
- Rollback: the previous release ignores the new table and column. It writes letters
  without the section.
