import { describe,expect,it } from 'vitest';
import { decodeSupplementalRaisePreview,decodeSupplementalReviewPoints } from './native-supplemental-review-point-contracts';
const w='81c0f133-d796-48d2-a47f-b2f8c4cf4459',p='402d3dbf-d427-407b-acd4-75f173af8cb5',g='bb6fc3b3-7174-4c27-b57a-0019d01324a1';
const point={reviewPointId:p,targetKind:'workpaper',targetId:w,targetRevision:'1',clientId:g,engagementId:g,
  dispositionRevision:'1',raisedByUserId:p,raisedAt:'2026-12-17T02:00:00.000001Z',significant:true,cleared:false,comment:'Scoped synthetic review point',status:'BLOCKING'};
const list={nativeSupplementalReviewPointsOnly:true,workpaperId:w,engagementId:g,targetRevision:'1',canRaise:true,items:[point]};
const proof={requestId:p,requestHash:'a'.repeat(64),reviewBasis:'b'.repeat(64),workpaperId:w,engagementId:g,targetRevision:'1',fields:{significant:true,comment:'Exact reviewed comment'},canProceed:true,blockers:[]};
describe('exact supplemental review point contracts',()=>{
  it('requires the explicit narrow origin and exact immutable workpaper revision',()=>{
    expect(decodeSupplementalReviewPoints(list,'list').items[0]?.reviewPointId).toBe(p);
    expect(()=>decodeSupplementalReviewPoints({...list,nativeSupplementalReviewPointsOnly:false},'list')).toThrow();
    expect(()=>decodeSupplementalReviewPoints({...list,items:[{...point,targetId:g}]},'list')).toThrow();
    expect(()=>decodeSupplementalReviewPoints({...list,items:[{...point,targetRevision:'2'}]},'list')).toThrow();
    expect(()=>decodeSupplementalReviewPoints({...list,items:[...list.items,...list.items]},'list')).toThrow();
  });
  it('requires an explicit reviewed draft basis, revision and nonblank comment',()=>{
    expect(decodeSupplementalRaisePreview(proof,'proof').requestHash).toBe(proof.requestHash);
    expect(()=>decodeSupplementalRaisePreview({...proof,blockers:['unavailable']},'proof')).toThrow();
    expect(()=>decodeSupplementalRaisePreview({...proof,fields:{...proof.fields,comment:' '}},'proof')).toThrow();
  });
});
