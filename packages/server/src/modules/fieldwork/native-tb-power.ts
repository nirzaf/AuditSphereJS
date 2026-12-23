import type { CompletionActor as Actor, CompletionAuthority as Context, CompletionTx as Tx } from './completion-authority.js';

/** A current grant naming exactly this engagement for one native trial-balance power. */
export async function exactTbPower(tx:Tx,actor:Actor,ctx:Context,capability:string,at:Date){
  const {firmId,clientId,engagementId}=ctx.scope;
  const grant=await tx.roleGrant.findFirst({where:{firmId,clientId,engagementId,userId:actor.userId,capability,
    grantedAt:{lte:at},revokedAt:null,OR:[{expiresAt:null},{expiresAt:{gt:at}}]},select:{id:true}});
  return !!grant;
}
