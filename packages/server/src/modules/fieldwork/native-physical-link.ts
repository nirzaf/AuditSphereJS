import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { planningCapability } from '../../platform/authorization.js';
import { blocked, denied, stale, type CompletionActor as Actor, type CompletionAuthority as Context,
  type CompletionTx as Tx } from './completion-authority.js';
import { digest, identifier, manualAvailable, manualCommand, parse, pins } from './manual-audit-access.js';

const powers={prepare:'NATIVE_MANUAL_PROCEDURE_AUTHOR',review:'NATIVE_MANUAL_PROCEDURE_PUBLISH'} as const;
const input=z.strictObject({procedureId:identifier});
const checked=z.object({nativePhysicalAssociationOnly:z.literal(true),activationId:identifier,engagementVersion:z.number().int(),
  inputGeneration:z.string(),publicationId:identifier,applicabilityId:identifier,contentHash:digest});

// This relationship records a staff association, not verified custody,
// an evidence selection, a review of the item, or a movement of the file.
export async function readPhysicalAssociations(tx:Tx,actor:Actor,ctx:Context,itemId:string) {
  if (ctx.obstacle || !ctx.prepare || !await manualAvailable(tx,actor,ctx.scope,powers)) return {};
  const links=await tx.nativePhysicalProcedureLink.findMany({
    where:{...pins(ctx),itemId},take:101,orderBy:[{createdAt:'asc'},{id:'asc'}],
    select:{id:true,definitionId:true,createdAt:true,contentHash:true,publicationId:true,
      definition:{select:{code:true,title:true,contentHash:true}},
      publication:{select:{kind:true,definitionId:true,contentHash:true}},
      applicability:{select:{kind:true,definitionId:true,publicationId:true,contentHash:true}}},
  });
  if (links.length>100) throw blocked('The retained procedure association list is too large.');
  return {nativePhysicalProcedureLinks:true,procedureLinks:links.map(link=>{
    const {definition,publication,applicability,definitionId,contentHash}=link;
    if (definition.contentHash!==contentHash || publication.kind!=='PUBLISH' || applicability.kind!=='APPLICABLE' ||
        publication.definitionId!==definitionId || applicability.definitionId!==definitionId ||
        publication.contentHash!==contentHash || applicability.contentHash!==contentHash ||
        applicability.publicationId!==link.publicationId) throw stale();
    return {id:link.id,procedureId:definitionId,code:definition.code,title:definition.title,linkedAt:link.createdAt.toISOString()};
  })};
}

export async function linkPhysicalProcedure(actor:Actor,itemKey:string,raw:unknown) {
  if (!actor.staff) throw denied();
  const itemId=parse(identifier,itemKey), {procedureId:definitionId}=parse(input,raw);
  const owner=await db.nativePhysicalItem.findFirst({
    where:{firmId:actor.firmId,id:itemId,engagement:{memberships:{some:{userId:actor.userId}}}},
    select:{engagementId:true,clientId:true},
  });
  if (!owner) throw denied();
  const review=await db.membership.findFirst({
    where:{firmId:actor.firmId,clientId:owner.clientId,engagementId:owner.engagementId,userId:actor.userId,role:{in:['REVIEWER','APPROVER']}},
    select:{userId:true},
  });
  return manualCommand(actor,owner.engagementId,powers,!!review,async(tx,ctx)=>{
    const {firmId:f,clientId:c,engagementId:g}=ctx.scope;
    if (owner.clientId!==c || !ctx.prepare || !await planningCapability(tx,actor.userId,'NATIVE_PHYSICAL_CUSTODY',ctx.scope)) throw denied();
    const actorEpoch=BigInt(actor.generation);
    const [row]=await tx.$queryRaw<{proof:unknown}[]>`SELECT native_physical_procedure_basis(
      ${f}::uuid,${c}::uuid,${g}::uuid,${actor.userId}::uuid,${actor.sessionId}::uuid,${actorEpoch}::bigint,
      ${itemId}::uuid,${definitionId}::uuid) AS proof`;
    const proof=checked.parse(row?.proof);
    if (proof.activationId!==ctx.activationId || proof.engagementVersion!==ctx.engagementVersion ||
        proof.inputGeneration!==String(ctx.inputGeneration)) throw stale();
    const where={...ctx.scope,itemId,definitionId};
    const existing=await tx.nativePhysicalProcedureLink.findFirst({where});
    if (!existing && await tx.nativePhysicalProcedureLink.count({where:{...pins(ctx),itemId}})>=100) throw blocked();
    const stored=existing??await tx.nativePhysicalProcedureLink.create({data:{
      ...where,id:randomUUID(),actorUserId:actor.userId,actorSessionId:actor.sessionId,actorEpoch,
    }});
    if (stored.publicationId!==proof.publicationId || stored.applicabilityId!==proof.applicabilityId ||
      stored.contentHash!==proof.contentHash) throw stale();
    return stored.id;
  });
}
