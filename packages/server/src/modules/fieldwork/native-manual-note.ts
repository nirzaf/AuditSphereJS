import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { planningCapability } from '../../platform/authorization.js';
import { blocked, denied, stale, type CompletionActor as Actor, type CompletionAuthority as Context,
  type CompletionTx as Tx } from './completion-authority.js';
import { identifier, invalid, manualCommand, narrative, parse } from './manual-audit-access.js';
import { supplementalPlanning } from './manual-result-planning.js';

const resultPowers={prepare:'NATIVE_MANUAL_RESULT_SUBMIT',review:'NATIVE_MANUAL_RESULT_REVIEW'} as const;
const opening=z.strictObject({resultId:identifier,field:z.enum(['WORK_PERFORMED','CONCLUSION']),
  excerpt:narrative(500),body:narrative(4000)});
const event=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('RESPONSE'),body:narrative(4000)}),
  z.strictObject({kind:z.literal('RESOLVED'),body:z.preprocess(
    value=>value==null||typeof value==='string'&&!value.trim()?'Resolved.':value,narrative(4000))}),
]);
type Submitted={resultId:string|null;submittedBy:string|null;workPerformed:string|null;conclusion:string|null;state:string};

// Never return a truncated thread as proof that all its questions were closed.
// Read in bounded batches rather than querying every result individually.
export async function attachNotes<T extends Submitted>(tx:Tx,ctx:Context,actor:Actor,rows:T[]) {
  const resultIds=rows.flatMap(r=>r.resultId?[r.resultId]:[]);
  const notes=await tx.nativeManualResultNote.findMany({
    where:{...ctx.scope,resultId:{in:resultIds}},orderBy:[{createdAt:'asc'},{id:'asc'}],take:201,
    select:{id:true,resultId:true,field:true,excerpt:true,startOffset:true,body:true,actorUserId:true,createdAt:true},
  });
  if (notes.length>200) throw blocked('The scoped note history exceeds the display limit.');
  const events=await tx.nativeManualResultNoteEvent.findMany({
    where:{...ctx.scope,noteId:{in:notes.map(n=>n.id)}},orderBy:[{noteId:'asc'},{ordinal:'asc'}],take:501,
    select:{noteId:true,resultId:true,ordinal:true,actorUserId:true,kind:true,body:true,createdAt:true},
  });
  if (events.length>500) throw blocked('The scoped note event history exceeds the display limit.');
  const review=ctx.staffRole==='APPROVER'&&await planningCapability(tx,actor.userId,'NATIVE_MANUAL_NOTE_REVIEW',ctx.scope);
  const respond=ctx.staffRole==='PREPARER'&&await planningCapability(tx,actor.userId,'NATIVE_MANUAL_NOTE_RESPOND',ctx.scope);
  return rows.map(row=>{
    if (!row.resultId) return row;
    const pending=row.state==='SUBMITTED';
    const items=notes.filter(n=>n.resultId===row.resultId).map(note=>{
      const source=note.field==='WORK_PERFORMED'?row.workPerformed:row.conclusion;
      if (!source || source.indexOf(note.excerpt)!==note.startOffset || note.actorUserId===row.submittedBy) throw stale();
      let resolved=false;
      const thread=events.filter(e=>e.noteId===note.id).map((ev,i)=>{
        if (resolved || ev.resultId!==note.resultId || ev.ordinal!==BigInt(i+1) ||
          (ev.kind==='RESPONSE'?ev.actorUserId!==row.submittedBy:ev.kind!=='RESOLVED'||ev.actorUserId!==note.actorUserId)) throw stale();
        resolved=ev.kind==='RESOLVED';
        return {kind:ev.kind,actorUserId:ev.actorUserId,body:ev.body,createdAt:ev.createdAt.toISOString()};
      });
      if (!pending&&!resolved) throw stale();
      return {id:note.id,actorUserId:note.actorUserId,field:note.field,excerpt:note.excerpt,start:note.startOffset,
        body:note.body,createdAt:note.createdAt.toISOString(),status:resolved?'RESOLVED':'OPEN',events:thread,
        canResolve:pending&&review&&!resolved&&actor.userId===note.actorUserId};
    });
    return {...row,notes:{items,canOpen:pending&&review&&row.submittedBy!==actor.userId&&items.length<50,
      canResolve:items.some(n=>n.canResolve),
      canRespond:pending&&respond&&row.submittedBy===actor.userId&&items.some(n=>n.status==='OPEN'&&n.events.length<99)}};
  });
}

// Resolve only the owning scope before authorization. The current result,
// text, note and evidence are read only after that exact scope is locked.
export async function recordManualNote(actor:Actor,noteKey:string|null,raw:unknown) {
  const input=noteKey===null?parse(opening,raw):parse(event,raw);
  const isReview=!('kind' in input)||input.kind==='RESOLVED';
  const firmId=actor.firmId;
  const claim='resultId' in input
    ?await db.nativeManualProcedureResult.findFirst({where:{firmId,id:input.resultId},select:{clientId:true,engagementId:true}})
    :await db.nativeManualResultNote.findFirst({where:{firmId,id:parse(identifier,noteKey)},select:{clientId:true,engagementId:true}});
  if (!claim) throw denied();
  return manualCommand(actor,claim.engagementId,resultPowers,isReview,async(tx,ctx)=>{
    const scope=ctx.scope;
    if (claim.clientId!==scope.clientId || scope.firmId!==firmId ||
        !await planningCapability(tx,actor.userId,isReview?'NATIVE_MANUAL_NOTE_REVIEW':'NATIVE_MANUAL_NOTE_RESPOND',scope)) throw denied();
    const note=noteKey===null?null:await tx.nativeManualResultNote.findFirst({
      where:{...scope,id:noteKey},select:{id:true,resultId:true,actorUserId:true},
    });
    const resultId='resultId' in input?input.resultId:note?.resultId;
    if (!resultId || (note && isReview && note.actorUserId!==actor.userId)) throw denied();
    const result=await tx.nativeManualProcedureResult.findFirst({
      where:{...scope,id:resultId},select:{actorUserId:true,workPerformed:true,conclusion:true,
        review:{select:{id:true}},previewJson:true},
    });
    if (!result || isReview===(result.actorUserId===actor.userId)) throw denied();
    if (result.review) throw blocked();
    const current=await supplementalPlanning(tx,ctx);
    const previous=z.object({planningBasis:z.record(z.string(),z.unknown())}).parse(result.previewJson);
    if (!current || !isDeepStrictEqual(previous.planningBasis,current)) throw stale();
    const data={...scope,id:randomUUID(),resultId,actorUserId:actor.userId,actorSessionId:actor.sessionId,
      actorEpoch:BigInt(actor.generation),body:input.body};
    if ('field' in input) {
      const text=input.field==='WORK_PERFORMED'?result.workPerformed:result.conclusion;
      const start=text.indexOf(input.excerpt);
      if (start<0) throw invalid();
      const saved=await tx.nativeManualResultNote.create({data:{...data,field:input.field,excerpt:input.excerpt}});
      if (saved.startOffset!==start) throw stale();
      return {value:saved.id};
    }
    if (!note) throw denied();
    await tx.nativeManualResultNoteEvent.create({data:{...data,noteId:note.id,kind:input.kind}});
    return {value:true};
  });
}
