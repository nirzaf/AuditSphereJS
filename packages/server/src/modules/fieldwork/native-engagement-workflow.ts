import { z } from 'zod';
import { UiError } from '../../platform/ui-errors.js';
import { completionRead, denied, type CompletionActor } from './completion-authority.js';

const engagement = z.guid().refine(value => value !== '00000000-0000-0000-0000-000000000000');
const blocked = () => new UiError(400, 'gate.blocked', 'Active audit planning is unavailable for this engagement.');
const states = new Set(['OPEN','IN_PROGRESS','COMPLETED','CANCELLED']);

/**
 * Operational task dates are not phase deadlines. No synthetic phase, staffing,
 * handoff, archive, approval or completion state is inferred from their presence.
 */
export function nativeEngagementWorkflow(actor:CompletionActor,id:string,query:unknown) {
  if (!engagement.safeParse(id).success) throw denied();
  if (!z.object({}).strict().safeParse(query).success) throw new UiError(400,'request.invalid');
  return completionRead(actor,id.toLowerCase(),async(tx,context)=>{
    if (!context.prepare || !context.review) throw denied();
    if (context.obstacle || context.stage !== 'PORTAL_ACTIVE_PLANNING') throw blocked();
    const { scope } = context;
    const bindings = await tx.workflowTaskBinding.findMany({
      where:scope, select:{workTaskId:true},orderBy:[{phase:'asc'},{ordinal:'asc'},{id:'asc'}],take:501,
    });
    if (bindings.length>500) throw blocked();
    const work = await tx.workTask.findMany({
      where:{...scope,id:{in:bindings.map(b=>b.workTaskId)}},
      select:{id:true,title:true,status:true,dueDate:true},
    });
    const rows = new Map(work.map(task=>[task.id,task]));
    if (rows.size!==bindings.length) throw blocked();
    const tasks = bindings.map(binding=>{
      const row = rows.get(binding.workTaskId);
      if (!row || !states.has(row.status) || !row.title.trim()) throw blocked();
      return {id:row.id,title:row.title,status:row.status,dueDate:row.dueDate?.toISOString().slice(0,10)??null};
    });
    return {
      nativeActivePlanningOnly:true, engagementId:scope.engagementId, clientId:scope.clientId,
      serviceRoute:context.serviceRoute, canonicalStage:context.stage, canonicalIndex:null,
      canonicalLabel:'Active audit planning', currentPhase:'AUDIT_PLANNING', phases:null,
      responsibleRole:null, responsibleUsers:null, blockers:null, nextActions:null, archive:null,
      tasks, evaluatedAtUtc:new Date().toISOString(),
    };
  });
}
