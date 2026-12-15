# Docker Desktop stale Windows socket recovery

Observed failure: Docker Desktop 4.91.0 could not rename `sailor-ingest.sock` or `docker-secrets-engine/engine.sock`; Windows returned error 1920. Linux engine never became available.

Recovery performed on 2026-10-01:
1. Stopped only Docker Desktop/backend/diagnostic processes.
2. Renamed `%LOCALAPPDATA%/Docker/run` and `%LOCALAPPDATA%/docker-secrets-engine` to timestamped backup directories.
3. Created fresh directories at both original locations before starting Desktop.
4. Started Desktop and confirmed Docker Engine 29.8.0 and running `docker-desktop` WSL.

Both directories must be refreshed together when both sockets are malformed. The secrets-engine directory was inspected and contained only its runtime socket. Do not apply this to directories containing additional data without examining them.

No factory reset, prune, uninstall, WSL unregister, VHDX deletion, or container/volume deletion was performed. Preserve the runtime backups until recovery remains stable.

## Follow-up recovery — 2026-10-02

Docker Desktop 4.91.0 continued to fail with the same ingest-socket rename error. The supported Docker updater did not progress in the failed-start state, so WinGet's Docker Inc. package metadata was checked and the official 4.93.0 installer was downloaded; WinGet verified the installer SHA-256 before installation. After the user approved the Windows administrator prompt, installation completed.

Verified recovery: Docker Desktop 4.93.0 opened its dashboard, `docker info` returned Docker Engine 29.8.1, and `pnpm verify:task -- T068` successfully ran its PostgreSQL 18.6 Testcontainers test (1/1). No factory reset or Docker data/volume cleanup was used. The old runtime backup directories remain untouched.

Similar reported issue: https://github.com/docker/desktop-feedback/issues/676

## WSL Docker and long Windows integration tests · 2026-12-15

A Docker daemon running inside a WSL distribution has a separate lifetime from Windows Bun. During a local PostgreSQL 18.6 integration run, Prisma reported P2039 and PostgreSQL reported SQLSTATE 57P01. The WSL Docker daemon subsequently had a new start time. That error alone does not prove that a migration failed.

For this configuration, keep a foreground WSL session open in the distribution that owns the daemon throughout the command, including test teardown. Check the daemon and test container uptime with `wsl.exe -e docker ps`. Windows Testcontainers still needs a working Docker transport. The local run used a temporary current-user-only Windows named pipe to the WSL Docker CLI. No network listener was exposed. Closing the foreground WSL session after the command released the keepalive. The fee payment and letter terms integration tests passed this way.

This finding applies to the WSL-backed local run. It does not change the hosted Linux workflow or require Docker Desktop recovery.
