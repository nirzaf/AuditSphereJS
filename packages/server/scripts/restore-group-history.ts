import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { verifyAndRestoreGroupHistory } from '../src/modules/fieldwork/group-restore.js';

const inventory = z.strictObject({
  firmId: z.uuid(), groupId: z.uuid(),
  reports: z.array(z.strictObject({
    file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*\.json$/),
    scopeVersionId: z.uuid(), expectedSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  })).min(1),
});

function restore(args: string[]) {
  const [index, source, target] = args;
  if (!index || !source || !target || args.length !== 3)
    throw new Error('Usage: bun packages/server/scripts/restore-group-history.ts INVENTORY SOURCE_DIRECTORY RESTORE_DIRECTORY');
  const { firmId, groupId, reports } = inventory.parse(JSON.parse(readFileSync(index, 'utf8')));
  const dir = realpathSync(source);
  if (!lstatSync(dir).isDirectory() || (lstatSync(target, { throwIfNoEntry: false }) && realpathSync(target) === dir))
    throw new Error('Use separate source and restore directories');
  const items = reports.map(({ file, ...expected }) => {
    const path = join(dir, file);
    if (!lstatSync(path).isFile()) throw new Error('Expected a regular report file');
    return { ...expected, bytes: readFileSync(path) };
  });
  return verifyAndRestoreGroupHistory({ firmId, groupId }, items, target);
}

try {
  const result = restore(process.argv.slice(2));
  console.log(`Verified and restored ${result.periods.length} group reports. See retention-history.json.`);
} catch (error) {
  // Invalid inventory and filesystem errors may include confidential paths or data.
  console.error(error instanceof Error && error.message.startsWith('Usage:') ? error.message :
    'Group restore failed. Check the trusted inventory, retained reports, opening references and isolated destination.');
  process.exitCode = 1;
}
