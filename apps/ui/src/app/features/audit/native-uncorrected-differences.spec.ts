import { describe,expect,it } from 'vitest';
import { declareFields,differenceRead,differenceReceipt } from './native-uncorrected-differences-contracts';
const id='10000000-0000-4000-8000-000000000001';
const diff={accountArea:'CASH_AND_BANK',differenceType:'FACTUAL',description:'Synthetic test difference',amount:'-123.456789',currency:'QAR',qualitativeConcerns:null};
describe('native uncorrected differences',()=>{
 it('preserves the signed six-place amount',()=>expect(declareFields(diff,'difference').amount).toBe('-123.456789'));
 it('rejects float coercion, reduced precision and zero',()=>{
   for(const amount of [-123.456789,'-123.46','0.000000','-0.000000'])
     expect(()=>declareFields({...diff,amount},'difference')).toThrow();
 });
 it('rejects conflicting lineage or wrong currency',()=>{
   const x={nativeUncorrectedOnly:true,engagementId:id,currency:'QAR',canDeclare:false,planning:null,
     items:[{id,...diff,revision:'2',status:'EVALUATED',canEvaluate:false,evaluation:'Independent recorded evaluation'}]};
   expect(differenceRead(x,'difference').items[0]?.id).toBe(id);
   expect(()=>differenceRead({...x,items:[{...x.items[0],canEvaluate:true}]},'difference')).toThrow();
   expect(()=>differenceRead({...x,currency:'USD'},'difference')).toThrow();
 });
 it('rejects a generic period or workflow receipt',()=>expect(()=>differenceReceipt({id,status:'APPROVED'},'receipt')).toThrow());
});
