import { createRequire } from 'node:module';

const { Client } = createRequire(new URL('../packages/server/package.json', import.meta.url))('pg') as typeof import('pg');

// Compare exact decimal strings. PostgreSQL cluster identifiers exceed Number precision.
function validSystemId(value: string | undefined): value is string {
  return value !== undefined && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

function intervalSeconds(value: string | undefined) {
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

export async function checkBackup(env: NodeJS.ProcessEnv, now = Date.now()) {
  const issues: string[] = [];
  let walBacklog: { pendingFiles: string; oldestPendingAt: string | null } | null = null;
  const verified = env['BACKUP_VERIFIED_AT'] ?? '';
  const limit = intervalSeconds(env['BACKUP_MAX_AGE_SECONDS']);
  const time = Date.parse(verified);
  if (limit === null) issues.push('INVALID_BACKUP_INTERVAL');
  if (!Number.isFinite(time) || new Date(time).toISOString() !== verified || time > now) {
    issues.push('BACKUP_RECEIPT_UNVERIFIED');
  } else if (limit !== null && (now - time) / 1000 > limit) {
    issues.push('BACKUP_OVERDUE');
  }
  const pending = env['BACKUP_WAL_MAX_PENDING_SECONDS'];
  const pendingLimit = intervalSeconds(pending);
  const checkPending = pendingLimit !== null;
  if (pending !== undefined && !checkPending) issues.push('INVALID_WAL_PENDING_INTERVAL');

  const expected = env['BACKUP_EXPECTED_SYSTEM_ID'];
  const receipt = env['BACKUP_RECEIPT_SYSTEM_ID'];
  const checkIdentity = expected !== undefined || receipt !== undefined;
  let systemIdentity = checkIdentity ? 'unverified' : 'unchecked';
  if (checkIdentity) {
    if (!validSystemId(expected) || !validSystemId(receipt)) issues.push('INVALID_BACKUP_SYSTEM_ID');
    else if (receipt !== expected) issues.push('BACKUP_RECEIPT_SYSTEM_MISMATCH');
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
      const { rows } = await client.query<{ enabled: boolean; configured: boolean; noop: boolean; archived: boolean; failed: boolean }>(`
        SELECT current_setting('archive_mode') IN ('on', 'always') AND NOT pg_is_in_recovery() AS enabled,
          (current_setting('archive_command') ~ '[^[:space:]]' OR
           current_setting('archive_library') ~ '[^[:space:]]') AS configured,
          current_setting('archive_library') !~ '[^[:space:]]' AND
            current_setting('archive_command') ~ '^[[:space:]]*((/usr)?/bin/true|true|:|exit[[:space:]]+0|[Rr][Ee][Mm])[[:space:]]*;?[[:space:]]*$' AS noop,
          last_archived_time IS NOT NULL AS archived,
          last_failed_time IS NOT NULL AND
            (last_archived_time IS NULL OR last_failed_time >= last_archived_time) AS failed
        FROM pg_catalog.pg_stat_archiver
      `);
      const stats = rows[0];
      if (!stats.enabled) issues.push('WAL_ARCHIVE_NOT_ACTIVE_PRIMARY');
      else if (!stats.configured) issues.push('WAL_ARCHIVE_UNCONFIGURED');
      else if (stats.noop) issues.push('WAL_ARCHIVE_NOOP');
      if (stats.failed) issues.push('WAL_ARCHIVE_FAILED');
      else if (!stats.archived) issues.push('WAL_ARCHIVE_UNCONFIRMED');
      if (validSystemId(expected)) {
        try {
          const { rows: [target] } = await client.query<{ id: string }>(
            'SELECT system_identifier::text AS id FROM pg_catalog.pg_control_system()');
          if (!validSystemId(target?.id)) issues.push('BACKUP_SYSTEM_UNAVAILABLE');
          else if (target.id !== expected) issues.push('BACKUP_TARGET_SYSTEM_MISMATCH');
          else if (receipt === expected) systemIdentity = 'verified';
        } catch {
          issues.push('BACKUP_SYSTEM_UNAVAILABLE');
        }
      }
      if (stats.enabled && checkPending) {
        try {
          // Keep names on the server. An empty verified backlog is distinct from unavailable evidence.
          const { rows: [backlog] } = await client.query<{ pendingFiles: string; oldestPendingAt: Date | null;
            timestampsUsable: boolean; overdue: boolean }>(`
            SELECT COUNT(*)::text AS "pendingFiles", MIN(modification) AS "oldestPendingAt",
              COUNT(*) FILTER (WHERE modification IS NULL OR modification > statement_timestamp()) = 0 AS "timestampsUsable",
              COALESCE(EXTRACT(EPOCH FROM (statement_timestamp() - MIN(modification))) > $1::numeric, FALSE) AS overdue
            FROM pg_catalog.pg_ls_archive_statusdir() WHERE name LIKE '%.ready'
          `, [pendingLimit]);
          if (backlog?.overdue) issues.push('WAL_ARCHIVE_PENDING_OVERDUE');
          if (!backlog?.timestampsUsable || !/^(0|[1-9]\d*)$/.test(backlog.pendingFiles) ||
              (backlog.pendingFiles === '0') !== (backlog.oldestPendingAt === null))
            throw new Error('WAL backlog evidence is incomplete');
          walBacklog = { pendingFiles: backlog.pendingFiles, oldestPendingAt: backlog.oldestPendingAt?.toISOString() ?? null };
        } catch {
          issues.push('WAL_BACKLOG_UNAVAILABLE');
        }
      }
    } catch {
      issues.push('WAL_MONITOR_UNAVAILABLE');
    } finally {
      await client?.end();
    }
  }
  return {
    status: issues.length ? 'alert' : 'ok', owner: 'database-operations',
    runbook: 'docs/runbooks/backup-monitor.md', checkedAt: new Date(now).toISOString(), issues, walBacklog, systemIdentity,
  };
}

if (import.meta.main) {
  const result = await checkBackup(process.env);
  console.log(JSON.stringify(result));
  if (result.issues.length) process.exitCode = 1;
}
