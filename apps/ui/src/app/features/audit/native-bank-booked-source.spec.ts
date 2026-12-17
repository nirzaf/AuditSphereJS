import { describe, expect, it } from 'vitest';
import { nativeBookedDetail, nativeBookedPage, nativeBookedState, sameBookedCandidate } from './native-booked-source-contracts';

const id=(n:number)=>'10ba0200-0000-4000-8000-'+String(n).padStart(12,'0');
const flags={nativeZeroOpeningBookedSourceOnly:true,openingVerified:false,statementExternallyVerified:false,canDispatch:false};
const candidate={reconciliationId:id(1),sourceAsOfDate:'2026-12-31',entityIdentifier:'HQ',currency:'QAR',bookedAmount:'100000.000000',
  snapshotSha256:'b'.repeat(64),inputGeneration:'8',ledgerScheduleId:id(2),statementScheduleId:id(3)} satisfies Parameters<typeof sameBookedCandidate>[0];
const live={...candidate,...flags,eligible:true,blocker:null};
const stale={...candidate,...flags,eligible:false,bookedAmount:null,snapshotSha256:null,blocker:'Source changed'};
describe('restricted zero-opening booked source',()=>{
  it('never treats a stale amount, equal source identities or verification claims as safe',()=>{
    expect(nativeBookedDetail(stale,'detail').bookedAmount).toBeNull();
    expect(sameBookedCandidate(candidate,nativeBookedDetail(stale,'detail'))).toBe(false);
    expect(sameBookedCandidate(candidate,nativeBookedDetail(live,'detail'))).toBe(true);
    for(const value of [{...stale,bookedAmount:candidate.bookedAmount},{...stale,snapshotSha256:candidate.snapshotSha256},
      {...live,openingVerified:true},{...live,statementExternallyVerified:true},{...live,canDispatch:true},
      {...live,ledgerScheduleId:live.statementScheduleId},{...live,bookedAmount:100000}])
      expect(()=>nativeBookedDetail(value,'detail')).toThrow();
  });
  it('keeps reader and independent reviewer rights separate and validates bounded exact pages',()=>{
    const state={...flags,engagementId:id(4),canRead:true,canApprove:false,candidates:[]};
    expect(nativeBookedState(state,'state').canRead).toBe(true);
    expect(()=>nativeBookedState({...state,candidates:[{...candidate,canApprove:true}]},'state')).toThrow();
    const first={...flags,engagementId:id(4),page:0,pageSize:5,total:1,sources:[live]};
    expect(nativeBookedPage(first,'page').sources[0].bookedAmount).toBe('100000.000000');
    expect(nativeBookedPage({...first,page:1,sources:[]},'page').total).toBe(1);
    expect(()=>nativeBookedPage({...first,total:2},'page')).toThrow();
    expect(()=>nativeBookedPage({...first,sources:[live,live],total:2},'page')).toThrow();
  });
});
