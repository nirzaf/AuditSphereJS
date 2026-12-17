import { arr,bool,date,guid,instant,nat,nullable,obj,oneOf,sha256,str } from '../../core/decode';
import { delegationOwner } from '../portal/pbc-summary-delegation-contracts';
import { decodeLocalPbcPdf } from '../portal/local-pbc-pdf-contracts';

export const trueOnly=(v:unknown,p:string):true=>{if(v!==true)throw new Error(p+': expected native scope');return true;};
const falseOnly=(v:unknown,p:string):false=>{if(v!==false)throw new Error(p+': unsupported permission');return false;};
const nil=(v:unknown,p:string):null=>{if(v!==null)throw new Error(p+': unsupported content must be unavailable');return null;};
export const revision=(v:unknown,p:string)=>{
  const s=str(19)(v,p);
  if(!/^(0|[1-9]\d{0,18})$/.test(s)||BigInt(s)>9223372036854775807n)throw new Error(p+': invalid exact revision');
  return s;
};
const requiredText=(max:number)=>(v:unknown,p:string)=>{const s=str(max)(v,p);if(!s.trim())throw new Error(p+': expected text');return s;};
const objective=requiredText(2000),message=requiredText(4000);
const conversation=arr(obj({id:guid,at:instant,speaker:oneOf('staff','client'),body:message}),50);
const parked=oneOf('QUEUED_DISPATCH_DISABLED');
const local={nativeLocalPbcPdfAvailable:(v:unknown)=>v===true,attachmentsAvailable:(v:unknown)=>v===true,localPdfUpload:nullable(decodeLocalPbcPdf)};
const action=oneOf('PROPOSE','PUBLISH','MORE_FILES');
export type StaffPbcAction=ReturnType<typeof action>;
export const proposalFields=obj({description:objective,clientOwnerId:guid,membershipId:guid,reviewerId:guid,dueDate:date,requestedFormat:nullable(str(200))});
export const textFields=obj({body:message,expectedConversationRevision:revision});
const portalRequestSummaryShape={id:guid,area:str(200),objective,dueDate:date};
export const portalTextRequestSummary=obj({...portalRequestSummaryShape,periodStart:date,periodEnd:date,state:oneOf('Sent'),delegated:falseOnly,clarificationReason:nil,
  clarificationReasonTruncated:falseOnly,canWrite:bool,canUpload:falseOnly,canReply:bool});
export const staffPbcInbox=obj({nativePortalTextPbcOnly:trueOnly,engagementId:guid,canPropose:bool,canPublish:bool,
  serviceRoute:str(70),periodStart:date,periodEnd:date,
  clientOwners:arr(obj({id:guid,membershipId:guid,name:requiredText(300)}),100),
  reviewers:arr(obj({id:guid,name:requiredText(300)}),100),
  proposals:arr(obj({id:guid,proposerId:guid,clientOwnerId:guid,membershipId:guid,reviewerId:guid,description:objective,dueDate:date,
    requestedFormat:nullable(str(200)),canPublish:bool}),100),
  requests:arr(obj({...portalRequestSummaryShape,state:oneOf('Sent'),revision:oneOf('2'),conversationRevision:revision,canRequestMore:bool,
    canStartReview:falseOnly,canAccept:falseOnly,intents:nil,acceptance:nil,timeline:conversation,notificationState:parked,canPermitTextDelegation:(v:unknown)=>v===true,...local}),100)});
const transport={requestId:guid,reviewBasis:sha256,requestHash:sha256,canProceed:trueOnly,blockers:arr(str(4000),10)};
export const staffPbcPreview=obj({...transport,action,fields:(v:unknown)=>v});
export const staffPbcReceipt=obj({requestId:guid,requestHash:sha256,action,proposalId:nullable(guid),pbcRequestId:nullable(guid),
  communicationId:nullable(guid),conversationRevision:nullable(revision),notificationState:nullable(parked)});
export const staffPbcLookup=obj({found:bool,receipt:nullable(staffPbcReceipt)});
const portalPbcDetailShape=obj({nativePortalTextPbcOnly:trueOnly,...local,notificationDispatchEnabled:falseOnly,
  ...portalRequestSummaryShape,instructions:str(4000),conversationRevision:revision,canReply:bool,uploads:nil,hasMoreUploads:nil,state:oneOf('Sent'),
  revision:oneOf('2'),canUpload:bool,canDelegate:bool,acceptance:nil,
  firstSignIn:obj({completed:trueOnly})});
const portalPbcHistoryShape=obj({nativePortalTextPbcOnly:trueOnly,...local,notificationDispatchEnabled:falseOnly,
  requestId:guid,uploadPage:nat,conversationPage:nat,pageSize:nat,conversation,conversationRevision:revision,hasMoreConversation:bool,uploads:nil,hasMoreUploads:nil});
export function portalPbcDetail(v:unknown,p:string){
  const x=portalPbcDetailShape(v,p);
  if(x.nativeLocalPbcPdfAvailable!==x.attachmentsAvailable||!x.nativeLocalPbcPdfAvailable&&(x.localPdfUpload||x.canUpload)||
    x.localPdfUpload&&(x.localPdfUpload.pbcRequestId!==x.id||x.localPdfUpload.canComplete||x.localPdfUpload.canDownload))
    throw new Error(p+': unsupported local upload authority');
  const raw = v as Record<string,unknown>;
  const delegation = raw['nativeTextDelegationOnly']===true?delegationOwner(v,p):null;
  if(delegation){
    if(!delegation.canManageDelegations)throw new Error(p+': invalid owner scope');
    assertDistinct(delegation.candidates.map(row=>row.permitId),'delegation permit');
    assertDistinct(delegation.delegations.map(row=>row.id),'summary access');
    if(delegation.delegations.some(row=>Date.parse(row.createdAt)>=Date.parse(row.expiresAt)))throw new Error(p+': invalid delegation expiry');
  }else if(x.canDelegate||raw['canManageDelegations']!==false||raw['delegations']!==null||raw['candidates']!==null)
    throw new Error(p+': unsupported delegation data');
  return {...x,delegation};
}
export function portalPbcHistory(v:unknown,p:string){
  const x=portalPbcHistoryShape(v,p);
  if(x.nativeLocalPbcPdfAvailable!==x.attachmentsAvailable||!x.nativeLocalPbcPdfAvailable&&x.localPdfUpload||
    x.localPdfUpload&&(x.localPdfUpload.pbcRequestId!==x.requestId||x.localPdfUpload.canComplete||x.localPdfUpload.canDownload))
    throw new Error(p+': unsupported local upload history');
  return x;
}
export const portalPbcPreview=obj({...transport,fields:textFields});
export const portalPbcReplyReceipt=obj({requestId:guid,pbcRequestId:guid,communicationId:guid,bodySha256:sha256});
export const optionalPortalPbcReplyReceipt=nullable(portalPbcReplyReceipt);
export function assertDistinct(ids:readonly string[],label:string){
  if(new Set(ids).size!==ids.length)throw new Error('Duplicate '+label);
}
