import { arr, bool, DecodeError, guid, instant, nat, nullable, obj, oneOf, sha256, str, type Decoder } from '../../core/decode';

export const independentVersion=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const versionName:Decoder<string>=(v,p)=>{if(typeof v!=='string'||!independentVersion.test(v))throw new DecodeError(p+': exact version required');return v;};
const programCode:Decoder<string>=(v,p)=>{if(typeof v!=='string'||!/^NATIVE-INDEPENDENT-[A-Za-z0-9._-]{1,64}$/.test(v))throw new DecodeError(p+': independent programme code required');return v;};
const marker:Decoder<true>=(v,p)=>{if(v!==true)throw new DecodeError(p+': independent catalogue marker required');return true;};
const policy=obj({id:guid,reference:str(300),sourceHash:sha256,contentDigest:sha256,effectiveFrom:instant,validUntil:instant,programCode});
export type IndependentPolicy=ReturnType<typeof policy>;
function scope(raw:unknown,p:string){
  const d=obj({nativeIndependentCatalogueOnly:marker,policy})(raw,p);
  const a=Date.parse(d.policy.effectiveFrom), b=Date.parse(d.policy.validUntil);
  if(!d.policy.reference.trim()||!Number.isFinite(a)||!Number.isFinite(b)||a>=b)
    throw new DecodeError(p+': exact retained deployment policy required');
  return d.policy;
}
export const decodeIndependentPolicy = scope;

const baseRecord={
  programVersionId:guid, version:versionName, status:oneOf('DRAFT','PUBLISHED'), sourceHash:sha256,
  contentDigest:sha256, procedureCount:nat,createdByUserId:guid,approvedByUserId:nullable(guid),
  publicationReviewReference:nullable(str(200)),createdAt:instant,approvedAt:nullable(instant),
};
const versionSummary=obj({...baseRecord,programCode,sectionCount:nat});
export type IndependentVersion=ReturnType<typeof versionSummary>;
const group=obj({sectionNumber:nat,sectionTitle:str(300),procedureCount:nat,assertions:arr(str(300),100)});
const root=obj({canPrepare:bool,canPublish:bool,canPublishSelected:bool,versions:arr(versionSummary,500),
  selectedVersion:nullable(versionSummary),sections:arr(group,20)});
function checkedVersion(v:ReturnType<typeof versionSummary>|ReturnType<typeof commandResult>, p:IndependentPolicy){
  return v.sourceHash===p.sourceHash&&v.contentDigest===p.contentDigest&&v.procedureCount>0&&
    (v.status==='PUBLISHED'
      ? !!v.approvedAt&&!!v.approvedByUserId&&v.approvedByUserId!==v.createdByUserId&&!!v.publicationReviewReference?.trim()
      : v.approvedAt===null&&v.approvedByUserId===null&&v.publicationReviewReference===null);
}
export function decodeIndependentLibrary(raw:unknown,path:string){
  const pin=scope(raw,path),d=root(raw,path),sel=d.selectedVersion;
  if(new Set(d.versions.map(v=>v.programVersionId)).size!==d.versions.length||
    new Set(d.versions.map(v=>v.version)).size!==d.versions.length||
    d.versions.some(v=>v.programCode!==pin.programCode||!checkedVersion(v,pin)||v.sectionCount<1||v.sectionCount>20)||
    (d.versions.length>0)!==!!sel||!sel&&d.sections.length>0||
    d.canPublishSelected&&(!d.canPublish||sel?.status!=='DRAFT')||
    d.sections.some((s,i)=>s.sectionNumber<1||s.sectionNumber>20||!s.sectionTitle.trim()||!s.procedureCount||
      (i>0&&d.sections[i-1].sectionNumber>=s.sectionNumber))||
    (sel&&(!d.versions.some(v=>JSON.stringify(v)===JSON.stringify(sel))||sel.sectionCount!==d.sections.length||
      sel.procedureCount!==d.sections.reduce((n,g)=>n+g.procedureCount,0))))
    throw new DecodeError(path+': inconsistent approved catalogue snapshot');
  return {...d,policy:pin};
}
const sectionRow=obj({procedureId:guid,sourceProcedureId:str(200),sectionNumber:nat,sectionTitle:str(300),ordinal:nat,
  sourceWording:str(20000),applicabilityCondition:nullable(str(4000)),expectedEvidence:nullable(str(4000))});
export function decodeIndependentSection(raw:unknown,p:string){
  const pin=scope(raw,p),v=obj({programVersionId:guid,sectionNumber:nat,sectionTitle:str(300),items:arr(sectionRow,500),
    totalCount:nat,page:nat,pageSize:nat})(raw,p);
  if(v.sectionNumber<1||v.sectionNumber>20||v.page<1||v.page>5||v.pageSize<1||v.pageSize>500||v.totalCount>500||
    v.items.length!==Math.min(v.pageSize,Math.max(0,v.totalCount-(v.page-1)*v.pageSize))||
    new Set(v.items.map(x=>x.procedureId)).size!==v.items.length||new Set(v.items.map(x=>x.sourceProcedureId)).size!==v.items.length||
    v.items.some((x,i)=>x.sectionNumber!==v.sectionNumber||x.sectionTitle!==v.sectionTitle||!x.sourceWording.trim()||
      !x.sourceProcedureId.trim()||!x.ordinal||(i>0&&v.items[i-1].ordinal>=x.ordinal)))
    throw new DecodeError(p+': inconsistent retained catalogue section');
  return {...v,policy:pin};
}
const commandResult=obj(baseRecord);
export function decodeIndependentOutcome(raw:unknown,p:string){
  const pin=scope(raw,p),v=commandResult(raw,p),ids=obj({commandId:guid})(raw,p);
  if(!checkedVersion(v,pin))throw new DecodeError(p+': mismatched version result');
  return {...v,...ids,policy:pin};
}
const fields:Decoder<Record<string,unknown>>=(v,p)=>{
  if(!v||typeof v!=='object'||Array.isArray(v))throw new DecodeError(p+': exact command fields required');
  return v as Record<string,unknown>;
};
const epoch:Decoder<string>=(v,p)=>{
  if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,18})$/.test(v)||BigInt(v)>9223372036854775807n)
    throw new DecodeError(p+': exact staff epoch required');return v;
};
export const decodeIndependentReceipt=obj({action:oneOf('PREPARE','PUBLISH'),commandId:guid,actorUserId:guid,actorEpoch:epoch,
  policyId:guid,fields,result:commandResult});
export const decodeIndependentLookup=obj({found:bool,receipt:nullable(decodeIndependentReceipt)});
