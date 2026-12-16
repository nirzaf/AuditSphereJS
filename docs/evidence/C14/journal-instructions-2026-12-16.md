# C14: reviewed journal instructions (2026-12-16)

Reference: AuditSphere 68b7367, `POST /api/ui/accounting/journals/{id}/workspace/instructions`.
The original unreviewed short route and external posting are not implemented by this path.

## Eligibility and response

The authenticated POST accepts the exact reviewed workspace basis, not a client-provided
revision, signer or approval. The current user needs a live matching staff seat and
scoped read, adjustment management and offline management evidence grants. The
journal must have an accepted or partially accepted OFFLINE decision on this revision,
an open source context and the independently accepted, sealed and validated trial
balance. Eligibility excludes reversals and source reflections. A grant, hold, journal
or source change can invalidate a previously displayed action.

The API re-reads those facts and compares the generated artifact in two separate
repeatable-read snapshots, then rechecks the session. It returns no-store CSV with
the journal identity, revision and reviewed basis headers. The bounded UTF-8 file
has 32 columns including retained source digests, actual period/book, management
evidence reference and time. Free text is quoted with spreadsheet formula guards,
amounts stay exact, and the file must balance. At most 500 lines and 8 MiB are
supported. The export is instructions only, not proof of an external posting,
a client signature, package application or approval of any other revision.

## Synthetic evidence

* Renderer vectors cover exact monetary bytes, time, quotes, formula prefixes,
  invalid lines and the size cap.
* The authenticated period integration checks missing credentials/authority,
  invalid or stale bodies, undecided and rejected drafts, granted and revoked
  access, accepted and partial dispositions, headers and unchanged retained
  technical and management counts.
* With `RUN_JOURNAL_MANAGEMENT_BROWSER=1` and `RUN_JOURNAL_INSTRUCTIONS_BROWSER=1`,
  Chromium recovers a deliberately withheld management write response and
  downloads the actual reviewed file. The test compares the browser bytes to
  the real HTTP response, including the expected header and exactly one export
  POST. No portal, provider or ledger writes are involved in exporting.

Rollback: revert the reader and UI together. Preserve management receipts, journal
revisions and all evidence. No schema or provider change accompanies this route.
