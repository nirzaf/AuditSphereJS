import { describe,expect,it } from 'vitest';
import { decodeClientRepresentations,decodeRepresentationModel,decodeRepresentationLookup,decodeRepresentationPreview,decodeStaffRepresentations } from './native-representation-contracts';
const id=(x:number)=>'10000000-0000-4000-8000-'+String(x).padStart(12,'0');
const hash='a'.repeat(64);
const flags={nativePreIssueRepresentationOnly:true,wholeAuditCurrentnessVerified:false,signed:false,released:false};
const artifact={deliverableId:id(1),version:'1',artifactSha256:hash,fileName:'representation-letter-'+id(1)+'-v1.docx',byteCount:400};
const proof={...flags,kind:'REPRESENTATION_LETTER',action:'DRAFT',engagementId:id(6),requestId:id(1),reviewBasis:hash,requestHash:hash,sourceDigest:hash,canProceed:true,
 ...artifact,clientName:'Synthetic client',periodStart:'2026-01-01',periodEnd:'2026-12-31',templateSha256:hash,materialityAssessmentId:id(2),
 differenceAssessmentId:id(3),differenceReviewId:id(4),differencePopulationHash:hash,differenceRatificationId:id(5),uncorrectedCount:3,
 grossUncorrected:'100.000000',netUncorrected:'-10.000000',currency:'QAR',approvedTemplateSections:[{heading:'Synthetic scope',paragraphs:['Unsigned draft only']}],
 mandateId:null,recipientLabel:null};
const client={...flags,engagementId:id(6),signedLetters:null,bundles:null,documents:[{...artifact,reviewId:id(7),
 kind:'REPRESENTATION_LETTER',title:'Representation letter',acknowledgedAt:null,downloadPath:'/api/ui/portal/native-representations/'+id(7)+'/download'}]};
describe('unsigned representation projections',()=>{
 it('retains reviewed source evidence and rejects fabricated currentness or altered audience',()=>{
  expect(decodeRepresentationPreview(proof,'preview').model?.uncorrectedCount).toBe(3);
  expect(()=>decodeRepresentationModel({...proof,netUncorrected:'-100.000001'},'basis')).toThrow();
  expect(()=>decodeRepresentationPreview({...proof,wholeAuditCurrentnessVerified:true},'preview')).toThrow();
  const none={...proof,uncorrectedCount:0,grossUncorrected:'0.000000',netUncorrected:'0.000000',differenceAssessmentId:null,differenceReviewId:null,
    differencePopulationHash:null,differenceRatificationId:null};
  expect(decodeRepresentationModel(none,'basis').uncorrectedCount).toBe(0);
  expect(()=>decodeRepresentationModel({...none,grossUncorrected:'1.000000'},'basis')).toThrow();
  expect(()=>decodeRepresentationModel({...proof,uncorrectedCount:0},'basis')).toThrow();
  expect(()=>decodeRepresentationPreview({...proof,action:'SHARE',mandateId:id(7)},'preview')).toThrow();
 });
 it('binds each client-visible DOCX path, version and literal unsupported channels',()=>{
  expect(decodeClientRepresentations(client,'client').documents[0].sha256).toBe(hash);
  expect(()=>decodeClientRepresentations({...client,signedLetters:[]},'client')).toThrow();
  expect(()=>decodeClientRepresentations({...client,documents:[{...client.documents[0],downloadPath:'/api/ui/portal/documents/'+id(7)+'/download'}]},'client')).toThrow();
  expect(()=>decodeClientRepresentations({...client,documents:[{...client.documents[0],version:'2'}]},'client')).toThrow();
 });
 it('rejects a claimed original receipt with no retained decision',()=>{
  expect(decodeRepresentationLookup({...flags,found:false,receipt:null},'receipt').receipt).toBeNull();
  expect(()=>decodeRepresentationLookup({...flags,found:true,receipt:null},'receipt')).toThrow();
 });
 it('never lets the preparer share a draft even with aggregate scope',()=>{
  const state={...flags,kind:'REPRESENTATION_LETTER',engagementId:id(6),sourceDigest:hash,obstacle:null,canPrepare:false,canShare:true,
    mandate:{mandateId:id(8),recipientLabel:'Verified synthetic recipient'},
    drafts:[{...artifact,sourceDigest:hash,current:true,preparedByMe:true,canShare:false,reviewId:null,acknowledgedAt:null,signedCopy:null,
      downloadPath:'/api/ui/deliverables/'+id(1)+'/native-representation/download'}]};
  expect(decodeStaffRepresentations(state,'staff').drafts[0].canShare).toBe(false);
  expect(()=>decodeStaffRepresentations({...state,drafts:[{...state.drafts[0],canShare:true}]},'staff')).toThrow();
 });
});
