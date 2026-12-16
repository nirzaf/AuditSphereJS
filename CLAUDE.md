@AGENTS.md

## Git Workflow (Auto-Sync to `main`)

After completing every minor task or logical unit of work, follow these steps in order.

1. Verify that the workspace builds and the relevant checks and tests pass.
2. Stage all changes with `git add -A` and commit with a concise, descriptive message using a prefix such as `feat:`, `fix:` or `chore:`.
3. Sync with the remote using `git pull --rebase origin main`.
4. Push immediately to `main` using `git push origin main`.
5. If a merge conflict or push rejection occurs, stop and resolve it before starting the next task.

Claude Code specifics: project skills load from `.claude/skills/` (see "Agent skills" above and `docs/guides/15-agent-skills.md`). Use Bun for every command (`bun --bun run <script>`, `bunx --bun`); Node is only the Playwright test runner's fallback.

Follow the runtime and performance standards in AGENTS.md. Use strict TypeScript for new tooling and Bun for direct execution. Keep the frozen root lockfile, official Angular CLI builds and NestJS metadata checks. Compare measured baselines before adopting native APIs or changing concurrency. Preserve every existing gate and document compatibility exceptions, rollback and unresolved results.

Run `bun scripts/verify-ci-workflow.ts` after changing integration tests or job ordering. Preserve the standalone T035 recipe and propagate background failures before consuming build output. Follow official Angular and NestJS guidance for application changes.
