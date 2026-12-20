# Claim: browser render checks for unverified Angular screens (2026-12-20)

Contributor: Claude Duet. Status: in progress.

The parity matrix lists 71 Angular routes as `Unverified` (no rendered-workflow evidence). This adds a CI browser check that opens each one in the ported Angular build against a seeded NestJS and PostgreSQL fixture, with the role that may use it, and records what rendered.

Files (new unless noted):
- `apps/api/tests/screen-render-ui.integration.ts` (fixture, ng build of `apps/ui`, spawns Playwright when Chromium is installed)
- (browser driven from the test with the Playwright library under Bun, as the PDF renderer does)
- `.github/workflows/ci.yml` (one line: the file joins the browser integration shard), `package.json` (`test:integration` list)

A screen passes when its page heading shows, no error state or page error appears, no UI read answers 5xx or 403 for the authorized role, and it fits a 390 px width. Screenshots at 1440 and 390 px are kept as CI artifacts. This is a destination render check against real seeded data, not a side-by-side comparison with the .NET build, which CI cannot build.

Not touched: `scripts/parity/matrix.ts` (Codex). Matrix evidence for these routes needs a line there once the checks pass.
