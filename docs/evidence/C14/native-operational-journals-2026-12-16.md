# Manual native client journals: first period and draft

Source: AuditSphere 68b736788a1b960d3b3ad8da80909b102e636d7d. Three mapped operations (create, list, detail) plus a restricted native branch on the existing reporting period command. Not full operational accounting.

## Admission and scope

* Requires the [current native mandate and profile](native-bookkeeping-2026-12-16.md) and opt-in flag. No seeded authorizations. Both actions require a role-matched seat and client or firm work grant. First period setup needs separate `NATIVE_PERIOD_MANAGE`; draft creation needs `NATIVE_OPERATIONAL_JOURNAL_DRAFT`.
* An explicit native profile ID and current client acceptance decision ID select the native period branch. One first period per client, revision 1, DRAFT, same functional currency, no prior period, **no opening balance claim**. Its ID is never a valid legacy period, trial balance, GL import or book. No external profile conversion.
* An additional exact acceptance decision ID is required for new journals. A single independently published chart must cover the accounting date. All codes resolve exactly to active posting accounts on it. No AR/AP control or invoice workflows. Two to 100 nonnegative, one-sided amounts, exactly balanced without rounding, at most 13 integer and six significant fractional places. Journal number is unique per client period. Header and all lines commit together.
* Read filters and counts cover only this native manual register; stopping the service does not promote another authority or erase history. This draft checkpoint has no posting, review, reversal or external effects.

## Verification and retention

Local synthetic PostgreSQL tests exercised real acceptance, independently published chart, period and journal writes, stale mandate, missing authority, duplicates, malformed figures, wrong dates/accounts, no external period and denied trial-balance read. The local production Angular journey uses `RUN_NATIVE_BOOKKEEPING_JOURNAL_BROWSER=1` to check the reviewed inputs, two commands, persisted list and exact retained lines. Migrations 123–124 and pg_dump recovery were exercised locally. Disable the native feature flag to stop new commands and preserve all records. No production migration or external ledger was used.

## Review and rework checkpoint

The enabled manual journal workspace also supports scoped GET `preview` and `snapshots`, and reviewed POST `submit`, `return`, `edit` and `rework` below an exact journal ID. This is an extension of the draft checkpoint above, not a claim of general bookkeeping readiness.

* Submission requires the original author, a fresh preview bound to the session, exact journal revision, live mandate, profile, native period, approved chart and all ordered lines. A returned version can be resubmitted unchanged with a new preview. Every actual submission retains its own immutable database-generated snapshot.
* Returning a submitted journal requires a different authorized reviewer with the separate client/firm-wide `NATIVE_OPERATIONAL_JOURNAL_REVIEW` capability, an exact submitted revision and a reason. The decision references the submission it reviewed, not the resulting returned revision.
* Only the original author can edit a draft or rework a returned journal. These create new content revisions, on the same period and approved chart, without replacing prior submitted evidence. The original journal number is fixed. A lost acknowledgement is resolved by reading the journal again, not by automatically repeating a write.
* Migrations 125–126 keep one ordered append-only transition history. These actions alone never post a journal or drive an external ledger. Disabling the feature leaves retained history intact.

The local synthetic HTTP/PostgreSQL suite checks stale and competing commands, author and independent reviewer restrictions, immutable snapshots, and exact reworked values on a second submission. To exercise the browser journey, add `RUN_NATIVE_BOOKKEEPING_JOURNAL_REVIEW_BROWSER=1` and `RUN_NATIVE_BOOKKEEPING_JOURNAL_REWORK_BROWSER=1` to the draft browser opt-in. The signed-in fixture uses separate author and reviewer sessions and checks both the retained submission and the changed draft.

## Native manual posting checkpoint

For the isolated single-period manual register only, reviewed POST `operational-journals/{journalId}/post` appends an independent approval, POSTED revision, command receipt and signed native ledger snapshot atomically. This action **changes the client's native books**. It is not a payment, an external posting, an ERP synchronization or a general journal import. Keep `AUDITSPHERE_NATIVE_MANUAL_POSTING_ENABLED` **off** outside a deliberately authorized evaluation; this additional gate has no enabled default. The base native bookkeeping flag and the reviewer’s exact client/firm-wide FIELDWORK_WRITE, REVIEW and POST grants plus matching current seat remain mandatory. There are no seeded grants.

* The reviewer cannot be the preparer. The fresh reviewer digest, exact retained submission, authority, current native mandate, period, currency and approved chart are rechecked. The signed lines come from the submitted evidence, not the request. A single journal can post once.
* GET `operational-posting-receipts/{commandId}` returns only the same authorized actor's retained command. Reusing the same key with another actor, journal or intent cannot cause a second effect. The mounted browser workspace resolves a lost acknowledgement by read-only receipt lookup and fresh detail, not an automatic retry. Do not rely on in-memory pending recovery across navigation.
* GET `operational-ledger` is a native movement read over actual posted records. It uses a bounded page, snapshot-through cursor, date/account range and local journal number/description filter. A reference narrows visible activity, not the trial balance. Figures use exact decimal arithmetic; a first-period activity balance is not an attestation of a prior opening balance. Unsupported sources, control flows, counterparty filters and chart-wide zero rows remain unavailable. No draft, submission or returned version contributes a movement.
* Local evidence: migration 127 and pg_dump recovery, a synthetic PostgreSQL HTTP test with competing commands, authorization, replay, stale review, exact ledger values and a pinned earlier read. With all previous journal browser opt-ins plus `RUN_NATIVE_BOOKKEEPING_JOURNAL_POST_BROWSER=1`, Chromium discards the successful posting response, recovers the exact actor-scoped receipt and checks the posted movements. No external or live data was used.

## Full manual reversal checkpoint

The reviewed `POST operational-journals/{journalId}/reversal` creates a **draft**, not a second posting. It requires an exact existing native POSTED original, a distinct journal number, a date in the same native period and approved chart, an explanation and an evidence reference. The reference records a human assertion, not a verified upload. Native posting must be enabled and the author must have the separate `NATIVE_OPERATIONAL_JOURNAL_REVERSE`, draft and work capabilities with the same client-wide authority. The original remains POSTED.

Migration 128 pins the actual posted command and revision. The database checks every retained original line, including account identity, order, description and exact opposite amounts. No caller-supplied reversal grid, partial reversal, nested reversal, second linked draft or editing of the mirror is supported. An unchanged command by the same authorized actor can recover its single draft. Submitted evidence and postings remain append-only.

The reversing journal still needs normal submission and independent posting. A pending link is visible on its journal, not as a ledger movement. A snapshot-through read excludes later postings and their links. Source filters distinguish standard and reversal movements without changing the trial balance basis.

The synthetic PostgreSQL and Chromium journey adds `RUN_NATIVE_BOOKKEEPING_JOURNAL_REVERSAL_BROWSER=1` and `RUN_NATIVE_BOOKKEEPING_JOURNAL_POST_REVERSAL_BROWSER=1` to the preceding opt-ins. It checks the posted reworked content, exact mirrored draft, independent approval, signed opposite lines and original link. The HTTP suite checks scoped denials, stale and duplicate requests, immutability, reciprocal links and earlier read stability. No live data, provider or external ledger was used.
