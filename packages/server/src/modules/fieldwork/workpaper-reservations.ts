import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { denied } from './period-journal.js';
import { lockPeriodWork, requireIntakeScope } from './period-ui.js';
import { loadPaper } from './workpaper-record.js';

type Tx = Prisma.TransactionClient;
type Scope = {firmId:string;clientId:string;engagementId:string};
const input = z.strictObject({documentKey:z.string().trim().toLowerCase().pipe(z.guid())});
const invalid = () => new UiError(400,'request.invalid');
export const reserved = () => new UiError(409,'gate.blocked','This workpaper is not available for editing.');

async function mayBreak(tx:Tx,actor:Actor,scope:Scope) {
  return await planningCapability(tx,actor.userId,'WORKPAPER_RESERVE_BREAK',scope) &&
    await planningCapability(tx,actor.userId,'REVIEW_RESOLVE',scope) &&
    !!await tx.membership.findFirst({where:{...scope,userId:actor.userId,role:'APPROVER',
      user:{role:'APPROVER',active:true}},select:{userId:true}});
}

async function current(tx:Tx,scope:Scope,workpaperId:string) {
  const rows=await tx.workpaperReservation.findMany({where:{...scope,workpaperId,release:null},
    select:{id:true,holderUserId:true,holderEpoch:true},take:2});
  if (rows.length>1) throw reserved();
  return rows[0];
}

export async function workpaperReservationView(tx:Tx,actor:Actor,scope:Scope,workpaperId:string,editable:boolean) {
  const held=await current(tx,scope,workpaperId);
  const heldByMe=held?.holderUserId===actor.userId;
  const writeBlocked=!!held && (!heldByMe || held.holderEpoch.toString()!==actor.generation);
  const canAcquire=!held && editable && await planningCapability(tx,actor.userId,'WORKPAPER_RESERVE',scope);
  const canRelease=!!held && (heldByMe || await mayBreak(tx,actor,scope));
  return {nativeWorkpaperOnly:true,workpaperId,lockId:held?.id??null,heldByMe,canAcquire,canRelease,writeBlocked};
}

function guarded<T>(actor:Actor,engagementId:string,apply:(tx:Tx,scope:Scope)=>Promise<T>) {
  if (!actor.staff) throw denied();
  return db.$transaction(async tx=>{
    const scope=await requireIntakeScope(tx,actor,engagementId,false);
    await lockPeriodWork(tx,actor,scope);
    await requireStaffSession(tx,actor);
    const fresh=await requireIntakeScope(tx,actor,engagementId,false);
    if (fresh.clientId!==scope.clientId) throw denied();
    return apply(tx,scope);
  },{isolationLevel:'ReadCommitted',timeout:20000});
}

export function reserveWorkpaper(actor:Actor,engagementId:string,body:unknown) {
  const parsed=input.safeParse(body);
  if (!parsed.success) throw invalid();
  const workpaperId=parsed.data.documentKey;
  return guarded(actor,engagementId,async(tx,scope)=>{
    if (!await planningCapability(tx,actor.userId,'WORKPAPER_RESERVE',scope)) throw denied();
    await requireIntakeScope(tx,actor,engagementId,true,'workpaper');
    const {workpaper,procedureStatus}=await loadPaper(actor,workpaperId,tx);
    if (workpaper.engagementId!==engagementId || workpaper.clientId!==scope.clientId) throw denied();
    if (workpaper.status!=='WORKING' || !['PLANNED','IN_PROGRESS','CHANGES_REQUIRED'].includes(procedureStatus))
      throw reserved();
    const existing=await current(tx,scope,workpaperId);
    if (existing) {
      if (existing.holderUserId!==actor.userId || existing.holderEpoch.toString()!==actor.generation) throw reserved();
      return {value:existing.id};
    }
    const held=await tx.workpaperReservation.create({data:{
      id:randomUUID(),...scope,workpaperId,holderUserId:actor.userId,
      holderEpoch:BigInt(actor.generation),holderSessionId:actor.sessionId,
    },select:{id:true}});
    return {value:held.id};
  });
}

export async function releaseWorkpaper(actor:Actor,id:string,body:unknown) {
  if (!z.strictObject({}).safeParse(body??{}).success) throw invalid();
  if (!actor.staff) throw denied();
  const where={id,firmId:actor.firmId};
  const link=await db.workpaperReservation.findFirst({where,select:{engagementId:true}});
  if (!link) throw denied();
  // An owner may relinquish an old reservation under a current session, even
  // when a professional hold blocks editing. No hold or edit grant changes.
  return guarded(actor,link.engagementId,async(tx,scope)=>{
    const held=await tx.workpaperReservation.findFirst({where:{...scope,id},
      select:{holderUserId:true,workpaperId:true,release:{select:{reservationId:true}}}});
    if (!held || (held.holderUserId!==actor.userId && !await mayBreak(tx,actor,scope))) throw denied();
    if (!held.release) await tx.workpaperReservationRelease.create({data:{
      ...scope,reservationId:id,workpaperId:held.workpaperId,actorUserId:actor.userId,
      actorEpoch:BigInt(actor.generation),actorSessionId:actor.sessionId,
    }});
    return {value:true};
  });
}
