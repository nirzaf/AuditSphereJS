import { createRequire } from 'node:module';

const { Client } = createRequire(new URL('../packages/server/package.json', import.meta.url))('pg') as typeof import('pg');

export async function checkBackup(env: NodeJS.ProcessEnv, now = Date.now()) {
  const issues: string[] = [];
  const verified = env['BACKUP_VERIFIED_AT'] ?? '';
  const limit = Number(env['BACKUP_MAX_AGE_SECONDS']);
  const time = Date.parse(verified);
  if (!Number.isSafeInteger(limit) || limit <= 0) issues.push('INVALID_BACKUP_INTERVAL');
  if (!Number.isFinite(time) || new Date(time).toISOString() !== verified || time > now) {
    issues.push('BACKUP_RECEIPT_UNVERIFIED');
  } else if ((now - time) / 1000 > limit) {
    issues.push('BACKUP_OVERDUE');
  }

  const url = env['BACKUP_MONITOR_DATABASE_URL'];
  if (!url) {
    issues.push('WAL_MONITOR_UNCONFIGURED');
  } else {
    let client: import('pg').Client | undefined;
    try {
      const parsed = new URL(url);
      if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname || parsed.pathname.length < 2) {
        throw new Error('Explicit PostgreSQL target required');
      }
      client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, query_timeout: 5000 });
      await client.connect();
      const { rows } = await client.query<{ enabled: boolean; archived: boolean; failed: boolean }>(`
        SELECT current_setting('archive_mode') IN ('on', 'always') AND NOT pg_is_in_recovery() AS enabled,
          last_archived_time IS NOT NULL AS archived,
          last_failed_time IS NOT NULL AND
            (last_archived_time IS NULL OR last_failed_time >= last_archived_time) AS failed
        FROM pg_catalog.pg_stat_archiver
      `);
      const stats = rows[0];
      if (!stats.enabled) issues.push('WAL_ARCHIVE_NOT_ACTIVE_PRIMARY');
      if (stats.failed) issues.push('WAL_ARCHIVE_FAILED');
      else if (!stats.archived) issues.push('WAL_ARCHIVE_UNCONFIRMED');
    } catch {
      issues.push('WAL_MONITOR_UNAVAILABLE');
    } finally {
      await client?.end();
    }
  }
  return {
    status: issues.length ? 'alert' : 'ok', owner: 'database-operations',
    runbook: 'docs/runbooks/backup-monitor.md', checkedAt: new Date(now).toISOString(), issues,
  };
}

if (import.meta.main) {
  const result = await checkBackup(process.env);
  console.log(JSON.stringify(result));
  if (result.issues.length) process.exitCode = 1;
}
