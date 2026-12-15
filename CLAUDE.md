@AGENTS.md

Claude Code specifics: project skills load from `.claude/skills/` (see "Agent skills" above and `docs/guides/15-agent-skills.md`). Use Bun for every command (`bun --bun run <script>`, `bunx --bun`); Node is only the Playwright test runner's fallback.

Follow the runtime and performance standards in AGENTS.md. Use strict TypeScript for new tooling and Bun for direct execution. Keep the frozen root lockfile, official Angular CLI builds and NestJS metadata checks. Compare measured baselines before adopting native APIs or changing concurrency. Preserve every existing gate and document compatibility exceptions, rollback and unresolved results.

Run `bun scripts/verify-ci-workflow.ts` after changing integration tests or job ordering. Preserve the standalone T035 recipe and propagate background failures before consuming build output. Follow official Angular and NestJS guidance for application changes.
