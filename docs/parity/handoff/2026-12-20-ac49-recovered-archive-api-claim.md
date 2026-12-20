# AC-49: recovered archive API read-back

Integration maintainer, base `b8218bae`. Own the archive PostgreSQL integration fixture and its recovery helpers for this check only; leave Angular screens, browser fixtures and planning untouched.

Extend the existing local WAL replay so a fresh restricted API process re-exports the independently reviewed frozen archive from recovered data. Compare the exact response and restored files to the primary, without changing runtime permissions, opening a new database listener, using a provider or claiming staging recovery. Run the existing archive integration and scoped repository gates.

Current comparison base `561d9c57` only adds disjoint consolidation scope evidence and a migration. The archive test files are unchanged between the two bases. The [recovery record](../../evidence/C26/ac49-physical-recovery.md#signed-in-api-read-back-from-the-recovered-point) describes the distinct API and storage boundaries.
