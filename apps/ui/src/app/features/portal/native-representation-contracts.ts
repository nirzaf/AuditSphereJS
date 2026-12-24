import { arr,bool,date,guid,instant,nat,nullable,obj,oneOf,sha256,str,type Decoder } from '../../core/decode';
import { representationArtifact,representationPath } from './native-representation-docx';

export const representationKind='REPRESENTATION_LETTER' as const;
export const representationRoot='/api/ui/portal/native-representations';
const only:Decoder<true>=(v,p)=>{if(v!==true)throw new Error(p+': explicit unsigned representation scope required');return true;};
const unavailable:Decoder<false>=(v,p)=>{if(v!==false)throw new Error(p+': unsupported release claim');return false;};
const nil:Decoder<null>=(v,p)=>{if(v!==null)throw new Error(p+': full readiness is not assessed');return null;};
export const text=(max:number):Decoder<string>=>(v,p)=>{const s=str(max)(v,p);if(!s.trim())throw new Error(p+': retained text required');return s;};
export const version:Decoder<string>=(v,p)=>{const s=str(3)(v,p);if(!/^(?:[1-9][0-9]?|100)$/.test(s))throw new Error(p+': invalid retained version');return s;};
export const epoch:Decoder<string>=(v,p)=>{
 const s=str(19)(v,p);if(!/^(?:0|[1-9]\d{0,18})$/.test(s)||BigInt(s)>9223372036854775807n)throw new Error(p+': invalid recorded actor epoch');return s;
};
const money:Decoder<string>=(v,p)=>{
 const s=str(32)(v,p);if(!/^-?(?:0|[1-9]\d{0,23})\.\d{6}$/.test(s)||s==='-0.000000')throw new Error(p+': exact signed fixed-six amount required');return s;
};
const amount=(x:string)=>BigInt(x.replace('.',''));
const section=obj({heading:text(200),paragraphs:arr(text(2000),12)});
const currency:Decoder<string>=(v,p)=>{const s=str(3)(v,p);if(!/^[A-Z]{3}$/.test(s))throw new Error(p+': exact currency required');return s;};
const modelRecord=obj({clientName:text(500),periodStart:date,periodEnd:date,templateSha256:sha256,
 materialityAssessmentId:guid,differenceAssessmentId:nullable(guid),differenceReviewId:nullable(guid),differencePopulationHash:nullable(sha256),
 differenceRatificationId:nullable(guid),uncorrectedCount:nat,grossUncorrected:money,netUncorrected:money,currency,
 approvedTemplateSections:arr(section,10)});
export function decodeRepresentationModel(v:unknown,p:string){
 const m=modelRecord(v,p),gross=amount(m.grossUncorrected),net=amount(m.netUncorrected);
 if(m.periodStart>m.periodEnd||m.uncorrectedCount>500||(m.uncorrectedCount===0)!==(m.differencePopulationHash===null)||!m.uncorrectedCount&&(gross!==0n||net!==0n)||gross<0n||(net<0n?-net:net)>gross||
    !m.approvedTemplateSections.length||m.approvedTemplateSections.some(s=>!s.paragraphs.length)||
    m.approvedTemplateSections.flatMap(s=>[s.heading,...s.paragraphs]).join('').length>16000)
  throw new Error(p+': inconsistent current template or difference control');
 return m;
}
export const representationMarker={nativePreIssueRepresentationOnly:only,wholeAuditCurrentnessVerified:unavailable,signed:unavailable,released:unavailable};
export const representationAction=oneOf('DRAFT','SHARE');
export type RepresentationAction=ReturnType<typeof representationAction>;
const metadata=obj({deliverableId:guid,artifactSha256:sha256,fileName:text(120),byteCount:nat,version});
export function decodeArtifact(v:unknown,p:string){
 const row=metadata(v,p);
 const artifact=representationArtifact({...row,sha256:row.artifactSha256},p);
 if(artifact.fileName!=='representation-letter-'+artifact.deliverableId+'-v'+row.version+'.docx')
  throw new Error(p+': DOCX filename does not match its exact retained version');
 return {...row,...artifact};
}
export const mandate=obj({mandateId:guid,recipientLabel:text(400)});
const pin={...representationMarker,kind:oneOf(representationKind),action:representationAction,engagementId:guid,requestId:guid,deliverableId:guid,
 reviewBasis:sha256,requestHash:sha256,sourceDigest:sha256,artifactSha256:sha256,version};
export const decodeRepresentationReceipt=obj({...pin,actorUserId:guid,actorEpoch:epoch,reviewId:nullable(guid),mandateId:nullable(guid)});
const representationLookup=obj({...representationMarker,found:bool,receipt:nullable(decodeRepresentationReceipt)});
export function decodeRepresentationLookup(v:unknown,p:string){
 const r=representationLookup(v,p);
 if(r.found!==!!r.receipt)throw new Error(p+': inconsistent exact receipt state');
 return r;
}

const mandatePreview=obj({mandateId:nullable(guid),recipientLabel:nullable(text(400))});
export function decodeRepresentationPreview(v:unknown,p:string){
 const r=obj({...pin,canProceed:only})(v,p),model=r.action==='DRAFT'?decodeRepresentationModel(v,p):null,artifact=decodeArtifact(v,p),
  target=mandatePreview(v,p);
 if(r.action==='DRAFT'?(target.mandateId!==null||target.recipientLabel!==null):(!target.mandateId||!target.recipientLabel))
   throw new Error(p+': wrong exact portal audience');
 return {...r,...artifact,...target,model};
}
export type RepresentationPreview=ReturnType<typeof decodeRepresentationPreview>;
const signedCopy=obj({status:oneOf('PENDING','RETURNED','MANUALLY_VERIFIED'),uploadedAt:instant});
function staffDraft(v:unknown,p:string){
 const draft=obj({signedCopy:nullable(signedCopy),current:bool,preparedByMe:bool,canShare:bool,sourceDigest:sha256,reviewId:nullable(guid),acknowledgedAt:nullable(instant),
  downloadPath:nullable(text(250))})(v,p),artifact=decodeArtifact(v,p);
 if(draft.downloadPath!==(draft.current?representationPath(artifact):null)||!draft.reviewId&&draft.acknowledgedAt||draft.canShare&&(!draft.current||draft.preparedByMe||!!draft.reviewId))
  throw new Error(p+': unexpected retained staff draft scope');
 return {...draft,...artifact};
}
export function decodeStaffRepresentations(v:unknown,p:string){
 const x=obj({...representationMarker,kind:oneOf(representationKind),engagementId:guid,canPrepare:bool,canShare:bool,obstacle:nullable(text(1000)),sourceDigest:nullable(sha256),mandate:nullable(mandate),
  drafts:arr(staffDraft,100)})(v,p);
 if(new Set(x.drafts.map(d=>d.deliverableId)).size!==x.drafts.length||x.drafts.filter(d=>d.current).length>1||
    x.drafts.some(d=>d.current&&d.sourceDigest!==x.sourceDigest||d.canShare&&!x.canShare)||x.canPrepare&&!x.sourceDigest||x.canShare&&(!x.mandate||!x.sourceDigest))
  throw new Error(p+': inconsistent current representation scope');
 return x;
}
const scanEligibility:Decoder<boolean>=(v,p)=>v===undefined?false:only(v,p);
function portalDocument(v:unknown,p:string){
 const doc=obj({reviewId:guid,title:text(300),kind:oneOf(representationKind),downloadPath:text(250),acknowledgedAt:nullable(instant),nativeRepresentationScanAvailable:scanEligibility})(v,p),
  artifact=decodeArtifact(v,p);
 if(doc.downloadPath!==representationPath(artifact,doc.reviewId)||doc.nativeRepresentationScanAvailable&&!doc.acknowledgedAt)throw new Error(p+': unexpected portal download path');
 return {...doc,...artifact};
}
export type RepresentationDocument=ReturnType<typeof portalDocument>;
export function decodeClientRepresentations(v:unknown,p:string){
 const x=obj({...representationMarker,engagementId:guid,documents:arr(portalDocument,50),signedLetters:nil,bundles:nil})(v,p);
 if(new Set(x.documents.map(d=>d.reviewId)).size!==x.documents.length)throw new Error(p+': duplicate exact portal disclosures');
 return x;
}
