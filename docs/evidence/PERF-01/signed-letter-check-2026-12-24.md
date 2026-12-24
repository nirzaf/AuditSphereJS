# The signed letter is no longer read and parsed for every check (2026-12-24)

Requirement: OPS-02 (proposed operating envelope). Baseline: `182cd1d0`.

## Finding

An engagement counts as cleared only while its signed engagement letter is the
verified one. That check runs for every portal request, several times, once for each
open engagement, and for much staff work too. Each time it loaded the signed PDF,
computed its checksum and opened the file in a separate worker. Opening took 129 to
165 ms, each time with the same answer.

It showed when a contact had two open engagements: the browser test of
[the engagement choice](../C24/portal-engagement-choice-2026-12-24.md) ran into its
time limits. One check of the client's sign-in made 152 statements, which took 47 ms
of its 783 ms; almost all the rest was four openings of the letter.

## Change

- Whether a PDF opens depends on its bytes alone. The server now remembers the SHA-256
  checksum of files that opened, at most 5,000 of them, until it restarts. A file that
  did not open, or a fault, is not remembered.
- Every check still compares the stored bytes with the recorded checksum. The database
  computes it, so the file is not sent to the server each time.
- Files: `platform/pdf-readability.ts`, `commercial/engagement-letter-terms-ui.ts`.
  No route, table, right or message changed.

## Measurement

Fixture: `portal-engagement-choice.integration` (one client, two open audits with a
signed letter each, one request on each), kept running after its preparation. Signed-in
requests over loopback, one after another: ten for each portal page, twelve for the
staff page. The two runs used the same build, except that "before" had the compiled
letter check of `182cd1d0`. Linux container with 4 cores, Bun 1.5.0, PostgreSQL 18.6
in Docker, nothing else running (load at most 2.3).

| Read | Before: median / slowest | After: median / slowest |
| --- | ---: | ---: |
| Check of the client's sign-in | 624 / 748 ms | 125 / 150 ms |
| Portal terms | 586 / 648 ms | 119 / 146 ms |
| Client's start page | 2,678 / 2,769 ms | 595 / 631 ms |
| One request | 1,552 / 1,635 ms | 346 / 427 ms |
| Client activity | 1,294 / 1,389 ms | 323 / 398 ms |
| Requests of an engagement, for staff | 682 / 727 ms | 212 / 250 ms |

Checksum of a stored file, loaded into the server against computed in the database:
about 13 ms against 2 to 4 ms for 1 MB, 60 to 66 against 12 to 24 ms for 5 MB, 92 to
123 against 15 to 17 ms for 10 MB.

## Safety checks

| Check | Result |
| --- | --- |
| `engagement-letter-terms-ui.integration`: the stored bytes of a verified letter are changed behind the database guards | the letter no longer counts |
| `question-file.test.ts`: a stored PDF is loaded once, and never under another checksum; a refused file is asked again | pass |

## Limits

- This is a small sample on one machine, not the staging load test that OPS-02 asks
  for. OPS-02 stays Partial.
- The start page still makes 772 statements for two engagements, because each part is
  read twice to notice a change in between.
- Rollback: the previous release needs no data change.
