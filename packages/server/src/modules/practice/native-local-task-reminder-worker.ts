import { db } from '../../platform/db.js';

// Existing worker poll drains only intentionally queued, reviewed requests; it
// never discovers work from tenant tasks or enqueues anything on a timer.
export async function processNativeTaskReminderPass(): Promise<number> {
  if (process.env.WORKFLOW_EXPERIENCE_ENABLED !== 'true' || process.env.NATIVE_LOCAL_TASK_REMINDERS_ENABLED !== 'true') return 0;
  const candidates=await db.$queryRaw<{id:string}[]>`SELECT id FROM native_task_reminder_pending()`;
  let processed=0;
  for (const candidate of candidates) {
    const [result]=await db.$queryRaw<{ran:boolean}[]>`SELECT native_task_reminder_execute(${candidate.id}::uuid) AS ran`;
    if (result?.ran) processed++;
  }
  return processed;
}
