import { arr,bool,date,guid,instant,nat,nullable,obj,oneOf,sha256,str,type Decoder } from '../../core/decode';
export const docxMime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const maxDocxBytes=2*1024*1024;
export const draftMarker:Decoder<true>=(v,p)=>{if(v!==true)throw new Error(p+': expected unsigned management draft');return true;};
export const draftText=(max:number):Decoder<string>=>(v,p)=>{const s=str(max)(v,p);if(!s.trim()||s!==s.trim())throw new Error(p+': missing reviewed text');return s;};
export const docxName:Decoder<string>=(v,p)=>{
 const s=str(120)(v,p);if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,114}\.docx$/.test(s)||s.includes('..'))throw new Error(p+': invalid DOCX filename');return s;
};
export const draftArtifact=obj({deliverableId:guid,sha256,fileName:docxName,byteCount:nat});
export type DraftArtifact=ReturnType<typeof draftArtifact>;
export const bytesDigest=async(bytes:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
export async function checkedDraftBytes(path:string,expected:DraftArtifact,signal?:AbortSignal){
 if(!(path==='/api/deliverables/'+expected.deliverableId+'/download'||/^\/api\/ui\/portal\/documents\/[a-f0-9-]{36}\/download$/.test(path))||expected.byteCount<22||expected.byteCount>maxDocxBytes)throw new Error('Invalid exact draft file request');
 const response=await fetch(path,{cache:'no-store',credentials:'same-origin',redirect:'error',signal,headers:{Accept:docxMime}});
 const h=response.headers,attachment=h.get('Content-Disposition'),length=h.get('Content-Length');
 if(!response.ok||h.get('Content-Type')!==docxMime||h.get('x-content-sha256')!==expected.sha256||
    length!==String(expected.byteCount)||attachment!=='attachment; filename="'+expected.fileName+'"'&&attachment!=='attachment; filename='+expected.fileName)
  throw new Error('Draft bytes or attachment identity could not be verified');
 const reader=response.body?.getReader();if(!reader)throw new Error('Draft download unavailable');
 const bytes=new Uint8Array(expected.byteCount);
 let offset=0;
 try{
   while(true){
     const next=await reader.read();if(next.done)break;
     if(offset+next.value.byteLength>bytes.byteLength){await reader.cancel();throw new Error('Draft file exceeded expected size');}
     bytes.set(next.value,offset);offset+=next.value.byteLength;
   }
 }finally{reader.releaseLock();}
 if(offset!==bytes.byteLength||bytes[0]!==0x50||bytes[1]!==0x4b||bytes[2]!==3||bytes[3]!==4||await bytesDigest(bytes.buffer)!==expected.sha256)
  throw new Error('The exact unsigned DOCX did not match its retained checksum');
 return new Blob([bytes],{type:docxMime});
}
export function saveDraft(blob:Blob,name:string){
 const url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}


const nil:Decoder<null>=(v,p)=>{if(v!==null)throw new Error(p+': unsupported portal document kind');return null;};
const context=obj({clientName:draftText(400),serviceRoute:draftText(100),periodStart:date,periodEnd:date});
const comment=obj({commentId:guid,bodySha256:sha256,body:draftText(4000),fromClient:bool,resolution:nullable(draftText(4000))});
export const draftVersion:Decoder<string>=(v,p)=>{
 const s=str(19)(v,p);if(!/^[1-9]\d{0,18}$/.test(s)||BigInt(s)>9223372036854775807n)throw new Error(p+': invalid exact draft version');return s;
};
const portalDocument=obj({reviewId:guid,deliverableId:guid,kind:oneOf('MANAGEMENT_LETTER'),title:draftText(300),version:draftVersion,
 sha256,byteCount:nat,fileName:docxName,downloadPath:str(180),sharedAt:instant,acknowledgedAt:nullable(instant),
 comments:arr(comment,100),context});
const portalScope=obj({nativeUnsignedManagementLetterOnly:draftMarker,documents:arr(portalDocument,50),signedLetters:nil,bundles:nil});
export function decodeSharedManagementDrafts(v:unknown,p:string){
 const x=portalScope(v,p);
 if(new Set(x.documents.map(r=>r.reviewId)).size!==x.documents.length||
    x.documents.some(d=>d.downloadPath!=='/api/ui/portal/documents/'+d.reviewId+'/download'||
    d.context.periodStart>d.context.periodEnd||d.byteCount<22||d.byteCount>maxDocxBytes||
    new Set(d.comments.map(c=>c.commentId)).size!==d.comments.length||
    d.acknowledgedAt!==null&&d.comments.some(c=>!c.resolution)))throw new Error(p+': unexpected version, scope, or acknowledgement');
 return x;
}
export type PortalManagementDraft=ReturnType<typeof portalDocument>;

export const finding=obj({findingId:guid,revision:draftVersion,designationId:guid,findingHash:sha256,designationHash:sha256,
 findingType:draftText(200),impact:draftText(20000),recommendation:draftText(2000),managementResponse:nullable(draftText(20000))});
const staffComment=obj({commentId:guid,body:draftText(4000),resolution:nullable(draftText(4000)),canResolve:bool});
const letterDraft=obj({deliverableId:guid,title:draftText(300),kind:oneOf('MANAGEMENT_LETTER'),version:draftVersion,sha256,byteCount:nat,
 fileName:docxName,downloadPath:nullable(str(180)),sourceDigest:sha256,canShare:bool,canWithdraw:bool,current:bool,
 status:oneOf('DRAFT','SHARED_FOR_REVIEW','WITHDRAWN'),reviewId:nullable(guid),recipientId:nullable(guid),recipientLabel:nullable(draftText(300)),
 acknowledgedAt:nullable(instant),comments:arr(staffComment,100)});
const draftRoster=obj({nativeUnsignedManagementLetterOnly:draftMarker,engagementId:guid,canPrepare:bool,canShare:bool,
 recipients:arr(obj({membershipId:guid,name:draftText(300)}),50),drafts:arr(letterDraft,100)});
function staffPresentation(x:ReturnType<typeof letterDraft>){
 return {...x,share:x.reviewId&&x.status==='SHARED_FOR_REVIEW'?
  {reviewId:x.reviewId,membershipId:x.recipientId,recipientLabel:x.recipientLabel,acknowledgedAt:x.acknowledgedAt,canWithdraw:x.canWithdraw,comments:x.comments}:null};
}
export function decodeStaffManagementDrafts(v:unknown,p:string){
 const x=draftRoster(v,p);
 if(new Set(x.drafts.map(r=>r.deliverableId)).size!==x.drafts.length||new Set(x.recipients.map(r=>r.membershipId)).size!==x.recipients.length||
    x.drafts.some(d=>d.downloadPath!==(d.current?'/api/deliverables/'+d.deliverableId+'/download':null)||d.byteCount<256||d.byteCount>maxDocxBytes||
      d.canShare&&(d.reviewId!==null||!d.current)||d.canWithdraw&&(d.status!=='SHARED_FOR_REVIEW'||!d.reviewId)||
      (d.status==='DRAFT')!==(d.reviewId===null)||new Set(d.comments.map(c=>c.commentId)).size!==d.comments.length))
  throw new Error(p+': mismatched retained draft scope');
 return {...x,drafts:x.drafts.map(staffPresentation)};
}
export type StaffManagementDraft=ReturnType<typeof staffPresentation>;
export const staffDraftAction=oneOf('DRAFT','SHARE','WITHDRAW','RESOLVE');
export type DraftAction=ReturnType<typeof staffDraftAction>;
const provenance={nativeUnsignedManagementLetterOnly:draftMarker,action:staffDraftAction,engagementId:guid,requestId:guid,
 deliverableId:guid,reviewBasis:sha256,requestHash:sha256,sha256};
export const staffDraftBasePreview=obj({...provenance,canProceed:draftMarker});
export const draftPreviewDetails=obj({clientName:nullable(draftText(400)),periodEnd:nullable(date),sourceDigest:sha256,findings:arr(finding,50),fileName:docxName,byteCount:nat,version:draftVersion});
export const sharePreviewDetails=obj({recipientId:guid,recipientLabel:draftText(300),sourceDigest:sha256,findings:arr(finding,50),fileName:docxName,byteCount:nat,version:draftVersion});
export const withdrawPreviewDetails=obj({reviewId:guid,reason:draftText(2000),recipientId:guid,version:draftVersion});
export const resolvePreviewDetails=obj({reviewId:guid,commentId:guid,resolution:draftText(4000),body:draftText(4000),bodySha256:sha256});
export const draftReceipt=obj({...provenance,reviewId:nullable(guid),commentId:nullable(guid),actorUserId:guid,
 recipientId:nullable(guid),status:oneOf('DRAFT','SHARED_FOR_REVIEW','WITHDRAWN','RESOLVED')});
export function draftReceiptLookup(v:unknown,p:string){
 const r=obj({found:bool,receipt:nullable(draftReceipt)})(v,p);
 if(r.found!==!!r.receipt)throw new Error(p+': inconsistent actor receipt');return r;
}
