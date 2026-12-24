import { describe,expect,it } from 'vitest';
import { decodeScopedRepresentationScan,exactScope } from './native-representation-scan-contracts';
import { validReviewPdf } from './native-representation-scan-pdf';
const id=(n:number)=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0'),hash='a'.repeat(64);
const base={nativeRepresentationScanOnly:true,cryptographicSignatureVerified:false,signedByApplication:false,released:false,
 engagementId:id(1),deliverableId:id(2),reviewId:id(3),letterSha256:hash,scan:null,canUpload:true,authorizedSignatory:'Synthetic authorized representative',canVerify:false};
describe('signed copy of the representation letter',()=>{
 it('never infers upload or verification permissions from another role, signature claims or an altered draft',()=>{
  expect(decodeScopedRepresentationScan(base,'portal',false).canUpload).toBe(true);
  expect(()=>decodeScopedRepresentationScan(base,'staff',true)).toThrow();
  for(const patch of [{nativeRepresentationScanOnly:false},{released:true},{signedByApplication:true},{cryptographicSignatureVerified:true},{canVerify:true}])
    expect(()=>decodeScopedRepresentationScan({...base,...patch},'portal',false)).toThrow();
  expect(()=>exactScope(decodeScopedRepresentationScan(base,'portal',false),{deliverableId:id(4)})).toThrow();
 });
 it('distinguishes an uploaded scan from independently retained review and never exposes staff evidence to portal',()=>{
  const scan={scanId:id(4),scanSha256:hash,byteCount:400,uploadedAt:'2026-12-17T00:00:00Z',verificationId:null,status:'PENDING'};
  const staff={...base,authorizedSignatory:null,canUpload:false,canVerify:true,scan};
  expect(decodeScopedRepresentationScan(staff,'staff',true).scan?.status).toBe('PENDING');
  expect(()=>decodeScopedRepresentationScan({...staff,scan:{...scan,status:'MANUALLY_VERIFIED'}},'staff',true)).toThrow();
  const reviewed={...scan,verificationId:id(5),status:'MANUALLY_VERIFIED',verificationActorUserId:id(6),verificationReasonSha256:hash,verifiedAt:'2026-12-17T00:01:00Z'};
  expect(decodeScopedRepresentationScan({...staff,canVerify:false,scan:reviewed},'staff',true).scan?.verificationId).toBe(id(5));
  expect(()=>decodeScopedRepresentationScan({...staff,canVerify:false,scan:{...reviewed,verifiedAt:undefined}},'staff',true)).toThrow();
  expect(()=>decodeScopedRepresentationScan({...staff,authorizedSignatory:'Unexpected portal signatory'},'staff',true)).toThrow();
  const client={...base,canUpload:false,scan:{...scan,verificationId:id(5),status:'MANUALLY_VERIFIED'}};
  expect(decodeScopedRepresentationScan(client,'portal',false).scan?.verificationId).toBe(id(5));
  for(const key of ['signatory','verificationActorUserId','verificationReasonSha256','verifiedAt'])
    expect(()=>decodeScopedRepresentationScan({...client,scan:{...client.scan,[key]:null}},'portal',false)).toThrow();
 });
 it('lets the client send another copy only after one went back with a reason',()=>{
  const scan={scanId:id(4),scanSha256:hash,byteCount:400,uploadedAt:'2026-12-17T00:00:00Z',verificationId:null,status:'RETURNED',returnReason:'Page two is missing.',returnedAt:'2026-12-17T01:00:00Z'};
  expect(decodeScopedRepresentationScan({...base,scan},'portal',false).scan?.returnReason).toBe('Page two is missing.');
  expect(()=>decodeScopedRepresentationScan({...base,scan:{...scan,returnReason:null}},'portal',false)).toThrow();
  expect(()=>decodeScopedRepresentationScan({...base,scan:{...scan,status:'PENDING',returnReason:null}},'portal',false)).toThrow();
 });
 it('does not accept a fake filename alone or absent PDF end marker',()=>{
  expect(validReviewPdf(new TextEncoder().encode('%PDF-1.4\nSynthetic rendering stub\n%%EOF\n'))).toBe(true);
  expect(validReviewPdf(new TextEncoder().encode('Fake PDF content is not a PDF'))).toBe(false);
  expect(validReviewPdf(new TextEncoder().encode('%PDF-1.4\nSynthetic no terminator'))).toBe(false);
 });
});
