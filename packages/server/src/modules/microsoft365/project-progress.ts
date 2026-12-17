import { createHash } from 'node:crypto';
import { z } from 'zod';
import { UiError } from '../../platform/ui-errors.js';
import { projectProgressArtifact } from './project-progress.generated.js';

const DAY = 86_400_000;
const WINDOW = 30;
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const envelope = z.strictObject({
  version: z.literal(1),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  ledgerSha256: hash,
  publishedAtUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  excluded: z.number().int().min(0).max(5000),
  cards: z.array(z.strictObject({
    id: z.string().regex(/^T[0-9]{3}$/u),
    title: z.string().min(1).max(240).refine(title => title === title.trim() &&
      !/[\u0000-\u001f\u007f@]|:\/\/|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu.test(title)),
    status: z.enum(['COMPLETED','NOT_STARTED','IN_PROGRESS','IN_REVIEW','BLOCKED','REOPENED']),
  })).min(1).max(5000),
  digest: hash,
});

function unavailable() {
  return new UiError(400,'progress.unavailable','The published task-card snapshot could not be read or is invalid.');
}

/** Reads only the artifact compiled into this server build. Dates and totals are not supplied by clients. */
export function projectProgress(artifact: unknown = projectProgressArtifact, now = new Date()) {
  const parsed = envelope.safeParse(artifact);
  if (!parsed.success) throw unavailable();
  const { digest, ...payload } = parsed.data;
  const published = new Date(payload.publishedAtUtc);
  const age = now.getTime() - published.getTime();
  if (!Number.isFinite(age) || published.toISOString() !== payload.publishedAtUtc || age < -300_000 ||
    payload.cards.length + payload.excluded > 5000 || payload.cards.some((row,i,rows)=> i>0 && rows[i-1]!.id >= row.id) ||
    createHash('sha256').update(JSON.stringify(payload)).digest('hex') !== digest)
    throw unavailable();

  // The JS ledger has no reviewed mapping to the source's numbered accounting modules or audit phases.
  // Keep such categories untracked, not zero-complete or silently guessed from task titles.
  const tasks = payload.cards.map(row => ({...row,workPackage:'',modules:[] as number[],blockedReason:''}));
  const completed = tasks.filter(row=>row.status === 'COMPLETED').length;
  const active = tasks.filter(row=>row.status === 'IN_PROGRESS' || row.status === 'IN_REVIEW').length;
  const blocked = tasks.filter(row=>row.status === 'BLOCKED').length;
  return {
    snapshot: {
      tasks, modules: [], auditTasks: [], sharedTasks: tasks, auditPhases: [],
      publishedAtUtc: payload.publishedAtUtc, publicationAgeDays: Math.max(0,Math.floor(age / DAY)),
      freshnessWindowDays: WINDOW, isStale: age > WINDOW * DAY, auditCompleted: 0, sharedCompleted: completed, completed,
      completionPercent: Math.floor(completed * 100 / tasks.length), active, blocked, pending: tasks.length - completed - active - blocked,
    },
    untracked: [
      { name:'Numbered accounting modules and audit phases', route:null },
      { name:'Practice leads', route:'/app/practice/leads' },
      { name:'Time and approvals', route:'/app/practice/time' },
      { name:'Firm finance', route:'/app/finance' },
      { name:'Documents and client portal', route:null },
      { name:'Durable operations', route:'/app/operations' },
      { name:'Firm and Microsoft 365 administration', route:'/app/administration' },
      ...(payload.excluded ? [{ name:`Not-applicable task cards (${payload.excluded}, excluded)`, route:null }] : []),
    ],
  };
}
