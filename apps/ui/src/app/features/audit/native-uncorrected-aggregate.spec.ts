import { describe,expect,it } from 'vitest';
import { decodeAggregateWorkspace } from './native-uncorrected-aggregate';
const id='10000000-0000-4000-8000-000000000001';
const row={assessmentId:id,status:'SUBMITTED',revision:'1',conclusion:'Aggregate judgment',current:true,canReview:true,basis:{rowCount:1,currency:'QAR',
 grossUncorrected:'1.250000',netUncorrected:'-1.250000',materialityAssessmentId:id,ratificationId:id,populationHash:'a'.repeat(64)}};
const view={nativeUncorrectedAggregateOnly:true,engagementId:id,canAggregate:false,items:[row]};
describe('uncorrected aggregate lineage',()=>{
 it('retains historical assessments without allowing review and accepts exact 16-digit totals',()=>{
   const history={...row,current:false,canReview:false};
   const basis={...row.basis,rowCount:500,grossUncorrected:'4999999999999999.999500',netUncorrected:'-4999999999999999.999500'};
   expect(decodeAggregateWorkspace({...view,items:[{...history,basis}]},'history').items[0]?.current).toBe(false);
   expect(()=>decodeAggregateWorkspace({...view,items:[{...history,canReview:true}]},'history')).toThrow();
 });
 it('retains approved population and exact signed values',()=>{
   expect(decodeAggregateWorkspace(view,'aggregate').items[0]?.basis.netUncorrected).toBe('-1.250000');
 });
 it('rejects missing authority, empty population and gross/net inconsistency',()=>{
   expect(()=>decodeAggregateWorkspace({...view,nativeUncorrectedAggregateOnly:false},'aggregate')).toThrow();
   expect(()=>decodeAggregateWorkspace({...view,items:[{...row,basis:{...row.basis,rowCount:0}}]},'aggregate')).toThrow();
   expect(()=>decodeAggregateWorkspace({...view,items:[{...row,basis:{...row.basis,grossUncorrected:'0.250000'}}]},'aggregate')).toThrow();
 });
});
