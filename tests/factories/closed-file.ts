type Db = (typeof import('@auditsphere/server'))['db'];
type Tx = Parameters<Parameters<Db['$transaction']>[0]>[0];

/**
 * Prepares a closed engagement file for a test. No application path can reopen or change one, because the database refuses it
 * (migration 202612240001_closed_file_read_only), so a fixture that needs to does it with the database's own rules switched off.
 */
export const changeClosedFile = <T>(db: Db, change: (tx: Tx) => Promise<T>): Promise<T> => db.$transaction(async tx => {
  await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
  return change(tx);
});
