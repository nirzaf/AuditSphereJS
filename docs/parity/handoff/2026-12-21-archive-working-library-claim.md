# AC-34 / K · Keep secondary copy plans separate from known working libraries

Integration maintainer, 21 December 2026. Base `b81896f0bcdde4d53e448e8ce90a8b3db6faa321`. Owned: reporting-side `records-archive-copies.ts`, the HTTP-only archive-copy assertions in `admin-m365-pbc-records-copies-ui.integration.ts`, C17 evidence, a checklist link and the archive readback troubleshooting note. No changes to Duet's browser code, Microsoft 365 setup/permissions, provider dispatch, file bytes or deadline policy.

Check exact scoped local drive bindings before registering a target, accepting a new local copy request or serving an actionable verification plan. A previously committed blocked operation remains accessible as historical evidence. Use only synthetic PostgreSQL and the existing signed-in loopback archive fixture; a separate library does not prove external eligibility.
