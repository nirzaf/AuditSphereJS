# C14: reviewed manual analytical comparisons (2026-12-16)

Reference: the five analytical preparation operations in AuditSphere at
`68b736788a1b960d3b3ad8da80909b102e636d7d`. This is a narrower native path,
not a claim that all analytical, evidence or accounting workflows are interchangeable.

## Scope

* The existing staff preparation page uses the engagement context, period state,
  preview, explicit execution and exact actor/request receipt. Selection is restricted
  to the current firm's activated financial statement audit, a current staff seat,
  a live engagement read and fieldwork grant, and a separately granted
  `ANALYTICAL_PREPARATION` capability. There is no new permission by default.
* The current period must match the engagement dates and currency and be open
  (draft or active). A selected comparison is an earlier period for this client and
  currency. Holds, changed inputs, stale reviews, absent clearance and untrusted
  comparisons do not produce evidence. Amounts are manually entered exact decimal
  strings; the comparison is not a reconstruction of a trial balance.
* The recorded movement ratio is (current minus prior) divided by the absolute
  prior amount, rounded to six decimal places with ties to even. Zero prior means
  no ratio and `INSUFFICIENT_DATA`, not zero movement. Otherwise the record is
  `DRAFT`. Neither status is independent review or a conclusion.
* Migration 117 accepts directed inserts on the receipt, not direct writes to
  analytical evidence by the API. The trigger creates the linked evidence and
  snapshot only after a successful receipt insert. The application reads it back
  and compares the retained facts to the reviewed calculation before commit.
  The snapshot SHA-256 covers the stored native bytes; byte-for-byte equivalence
  of every JSON escape and scale with another runtime is not asserted.
* Replay is actor, epoch, engagement, request and hash bound. There is no
  workpaper approval, ledger posting, external provider request or release.

## Local evidence

Synthetic data only. The focused Bun tests cover signed rounding boundaries,
overflow, missing denominator, request hashing and conflicting inputs. The
authenticated PostgreSQL 18.6 fee/activation fixture exercises independent staff
scope, CSRF, invalid comparisons, changed basis, assent, concurrent replay,
immutable evidence/receipt, zero denominator, a professional hold and revocation.
The opt-in `RUN_ANALYTICAL_PREPARATION_BROWSER=1` flow uses the built UI
against the same HTTP server. It suppresses the first successful acknowledgement,
reads the original receipt and verifies that no second write was sent.
The synthetic role rehearsal upgraded from 108 to 208 migrations, replayed the
history and checked a dump/restore. These checks do not stand in for hosted CI.

For rollback, disable new preparation writes and retain the immutable migration,
receipts and linked evidence. Do not revert the schema or delete audit history.
