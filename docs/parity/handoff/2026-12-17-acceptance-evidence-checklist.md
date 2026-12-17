# Acceptance evidence checklist, 17 December 2026

Contributor: Claude Duet. Base inspected: `b3d5c86` (C06 evidence formats), rebased on `b3d5c86`. This takes suggested task 1 in [parallel work](parallel-work.md).

## Files

- `apps/ui/src/app/features/acceptance/checklist.html`
- `apps/ui/src/app/features/acceptance/checklist.spec.ts`
- `docs/parity/progress.md` (appended section only)

`checklist.scss` was read and left unchanged. No API contract, migration, Prisma, shared style, route, CI, register or integration fixture is touched by this change. The earlier C06 commit `b3d5c86` changed the question evidence service and the two acceptance integration tests to port source 10018fb; that is recorded as D-P67 and is now released.

## Verified checks

- Component tests render one question each with required, optional and unneeded evidence. Only the required question shows the outstanding marker and Skip for now; every question offers the PDF, Word, JPG and PNG file input with its size label.
- A saved answer survives a deferral (request body carries the answer, reason and revisions), the question and the summary keep required evidence outstanding, the checklist stays blocked, and a later attachment clears both while the answer remains.
- The summary's Return to evidence button is a real button and moves focus to that question's file input.
- Presentation fix: the deferral help text and the unsupported-file alert are now tied to their controls with `aria-describedby`. No clearance or file-validation policy changed.

## Not performed

The 390 px and 1440 px comparison against the original application needs a real browser. No Playwright browser is installed in this checkout, so layout, wrapping and focus rings at those widths are not verified here; the component tests run in a DOM without layout.

Ownership of the files above is released.
