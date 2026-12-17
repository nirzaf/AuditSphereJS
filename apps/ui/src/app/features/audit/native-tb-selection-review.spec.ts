import { describe,expect,it } from 'vitest';
import { reviewReceiptLookup,scopedTbSampleSet } from './native-tb-account-sampling-contracts';
const selectionId='10000000-0000-4000-8000-000000000001',engagementId='10000000-0000-4000-8000-000000000002';
const id='10000000-0000-4000-8000-000000000003',hash='a'.repeat(64);
const sample={nativeTbAccountSamplingOnly:true,selectionId,engagementId,scheduleId:id,sourceDigest:hash,canReview:false,procedureId:id,
 method:'KEY_ITEM',rationale:'Recorded key item',status:'CHANGES_REQUIRED',selectionReview:{id,decision:'CHANGES_REQUIRED',comment:'Retained professional reason',revision:'2',reviewedAt:'2026-12-17T00:00:00Z'},
 selectedCount:1,selectedSignedTotal:'-100.000000',inputGeneration:'1',testedCount:null,exceptionCount:null,cutOffRecordedCount:null,subsequentMatchedCount:null,
 totalCount:1,page:1,pageSize:100,items:[{selectionItemId:id,sourceRowId:id,stableRowId:'true retained row',signedAmount:'-100.000000',currency:'QAR',inclusionReason:'Large balance',
 testResult:null,testRevision:null,exceptionAmount:null,cutOffTestId:null,cutOffIndicator:null,cutOffException:null,cutOffRevision:null,
 subsequentMatchId:null,subsequentState:null,matchedAmount:null,subsequentRevision:null,auditItemTestId:null,testWorkPerformed:null,evidenceReferences:null,
 contradictoryEvidence:null,followUp:null,testReviewed:null,testReviewDecision:null,testReviewComment:null,canReviewTest:false,canReview:false}]};
describe('exact retained whole-account selection review',()=>{
 it('keeps a terminal decision without any test result',()=>{
  const retained=scopedTbSampleSet(sample,'sample',{engagementId,selectionId});expect(retained.selectionReview?.decision).toBe('CHANGES_REQUIRED');
 });
 it('refuses cross-engagement, terminal actions, and unsupported per-item test authority',()=>{
  expect(()=>scopedTbSampleSet(sample,'sample',{engagementId:id,selectionId})).toThrow();
  expect(()=>scopedTbSampleSet({...sample,canReview:true},'sample',{engagementId,selectionId})).toThrow();
  expect(()=>scopedTbSampleSet({...sample,items:[{...sample.items[0],canReviewTest:true}]},'sample',{engagementId,selectionId})).toThrow();
 });
 it('requires an actual scoped actor receipt when found',()=>expect(()=>reviewReceiptLookup({found:true,receipt:null},'receipt')).toThrow());
});
