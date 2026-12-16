# Engagement workflow plan schedule rule

Reference: AuditSphere .NET master `5f14f0b65e862b23139b0556d178a762ef26ddd4`,
`src/AuditSphereOps.Application/Practice/EngagementWorkflowPlanService.cs`
(blob `3e9336e5a99e8f284752b01bdb144b2aac6e2552`), `LoadPreviewAsync`.

- An offset (including zero) requires a retained statutory milestone plan;
  without any offset, the preview has no schedule basis.
- Each offset adds calendar days to the statutory filing cutoff. Weekends
  are not shifted. The supported calendar is 0001-01-01 to 9999-12-31.
- Preserve the exact retained milestone ID and revision as inputs to the
  future preview digest. Leave authorization, latest scoped plan lookup
  and the digest itself to the preview orchestration.

Executable rule coverage: `packages/server/tests/workflow-plan-schedule.test.ts`.
This does not register a preview route, write tasks, or implement staffing,
evidence, PBC selections or receipt replay. No new operation is counted.

Local verification: `bun --bun run verify:affected` completed the server
build, both Angular builds, TypeScript checks and 406 Bun tests; the three
new focused tests also passed independently. Repository lint and the parity
matrix check passed.
