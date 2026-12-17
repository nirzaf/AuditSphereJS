# Global search and client hierarchy checks, 17 December 2026

Contributor: Claude Duet. Base inspected: `68a4a3c`, rebased on `68a4a3c`. This takes suggested tasks 2 and 3 in [parallel work](parallel-work.md).

## Files

- `apps/ui/src/app/features/search/search.spec.ts`
- `apps/ui/src/app/features/clients/client-relationships.ts`
- `apps/ui/src/app/features/clients/client-relationships.spec.ts`
- `docs/parity/progress.md` (appended section only)

`search.ts`, both stylesheets and every API contract, route and permission check are unchanged.

## Verified checks

- Search: slash focuses the box from the page and is ignored from a text area, input or select, with Ctrl, Meta or Alt, while a dialog is open, and after the component is destroyed. A newer typed search cancels the earlier request, so a late response cannot replace it; a response echoing an older term is refused; a firm-scope change cancels the pending request and clears results and the typed term.
- Client hierarchy: a transient failure on the next page keeps the last authorized page, announces the error and re-enables paging; a retry shows each new row once. A client change clears the previous client's rows before the new read returns.
- Fix: a 401 or 403 on a hierarchy page or the workspace read now removes the previously shown relationships, routings and client details and shows the top-level alert with Retry; a 401 also refreshes the session, as the shared API client does. Before this change the earlier client's rows stayed on screen after access was refused.

## Not performed

Long-name wrapping and paging layout at 390 px and 1440 px need a real browser, which this checkout does not have.

Ownership of the files above is released.
