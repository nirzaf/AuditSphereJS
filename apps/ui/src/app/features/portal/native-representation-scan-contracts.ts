import { bool,guid,instant,nat,nullable,obj,oneOf,sha256,str,type Decoder } from '../../core/decode';
import { scanMaxBytes } from './native-representation-scan-pdf';

const literal=<T extends boolean>(expected:T):Decoder<T>=>(v,p)=>{
 if(v!==expected)throw new Error(p+': unsupported signature claim');
 return expected;
};
const text=(max:number):Decoder<string>=>(v,p)=>{
 const s=str(max)(v,p);if(!s.trim()||s!==s.trim())throw new Error(p+': exact retained text required');return s;
};
const size:Decoder<number>=(v,p)=>{
 const n=nat(v,p);if(n<20||n>scanMaxBytes)throw new Error(p+': invalid PDF length');return n;
};
const scope={
 nativeRepresentationScanOnly:literal(true),cryptographicSignatureVerified:literal(false),
 signedByApplication:literal(false),released:literal(false),
 engagementId:guid,deliverableId:guid,reviewId:guid,letterSha256:sha256,
};
const scan=obj({scanId:guid,scanSha256:sha256,byteCount:size,uploadedAt:instant,verificationId:nullable(guid),status:oneOf('PENDING','RETURNED','MANUALLY_VERIFIED'),
 returnReason:nullable(text(2000)),returnedAt:nullable(instant),
 signatory:nullable(text(200)),verificationActorUserId:nullable(guid),verificationReasonSha256:nullable(sha256),verifiedAt:nullable(instant)});
const shape=obj({...scope,scan:nullable(scan),canUpload:bool,authorizedSignatory:nullable(text(200)),canVerify:bool});
export type ScopedRepresentationScan=ReturnType<typeof shape>;

export function decodeScopedRepresentationScan(v:unknown,p:string,staff:boolean){
 if(!staff&&v&&typeof v==='object'&&'scan' in v&&v.scan&&typeof v.scan==='object'&&
    ['signatory','verificationActorUserId','verificationReasonSha256','verifiedAt'].some(k=>Object.hasOwn(v.scan as object,k)))
   throw new Error(p+': staff-only scan fields must not be returned to the portal');
 const x=shape(v,p),s=x.scan;
 if(s&&((s.status==='MANUALLY_VERIFIED')!==!!s.verificationId||s.verificationId===s.scanId||
    !s.verificationId&&(s.verificationActorUserId!==null||s.verificationReasonSha256!==null||s.verifiedAt!==null))||
   staff&&(x.canUpload||x.authorizedSignatory!==null)||!staff&&(x.canVerify||!x.authorizedSignatory)||x.canUpload&&(!x.authorizedSignatory||s!==null&&s.status!=='RETURNED')||s&&(s.status==='RETURNED')!==!!s.returnReason||
   x.canVerify&&s?.status!=='PENDING'||
   staff&&s?.status==='MANUALLY_VERIFIED'&&(!s.verificationActorUserId||!s.verificationReasonSha256||!s.verifiedAt)||
   !staff&&s&&(s.signatory!==null||s.verificationActorUserId!==null||s.verificationReasonSha256!==null))
   throw new Error(p+': invalid scoped scan authority or history');
 return x;
}
export function scanFileName(scanId:string){return 'Management-signed-LOR-'+guid(scanId,'exact retained scan')+'.pdf';}
export function exactScope(v:ScopedRepresentationScan,expected:{deliverableId:string;reviewId?:string;engagementId?:string;letterSha256?:string}){
 if(v.deliverableId!==expected.deliverableId||expected.reviewId&&v.reviewId!==expected.reviewId||
    expected.engagementId&&v.engagementId!==expected.engagementId||expected.letterSha256&&v.letterSha256!==expected.letterSha256)
   throw new Error('The retained scan scope changed.');
 return v;
}
