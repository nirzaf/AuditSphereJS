import { describe,expect,it } from 'vitest';
import { itemLimitationLookup,readItemLimitation,recordLimitationFields } from './native-tb-account-sampling-contracts';
const id='10000000-0000-4000-8000-000000000031';
const inputs={workPerformed:'Read the exact account balance and recorded the scope restriction',followUp:'Request independent supporting detail',
 evidenceReferences:[],result:'LIMITATION',exceptionAmount:null,contradictoryEvidence:null};
const state={nativeTbItemLimitationOnly:true,canRecordLimitation:false,canReviewLimitation:false,
 limitation:{testId:id,workPerformed:inputs.workPerformed,followUp:inputs.followUp,revision:'1',status:'CHANGES_REQUIRED',
 review:{id,decision:'CHANGES_REQUIRED',comment:'Additional follow-up required',reviewedAt:'2026-12-17T00:00:00Z'}}};
describe('limit-only audit item',()=>{
 it('persists real narrative and follow-up without asserting evidence or a pass',()=>{
   expect(recordLimitationFields(inputs,'record').result).toBe('LIMITATION');
   for(const change of [{result:'PASS'},{evidenceReferences:['doc']},{followUp:''},{exceptionAmount:'0.000000'}])
     expect(()=>recordLimitationFields({...inputs,...change},'record')).toThrow();
 });
 it('reads the persisted 176 actor receipt without requiring preview-only facts',()=>{
   const hash='a'.repeat(64);
   const receipt={nativeTbItemLimitationOnly:true,engagementId:id,selectionId:id,selectionItemId:id,sourceRowId:id,
     signedAmount:'5.000000',sourceDigest:hash,testId:id,action:'RECORD',requestId:id,fields:inputs,
     reviewBasis:hash,requestHash:hash,id,revision:'1',actorUserId:id,status:'RECORDED',result:'LIMITATION'};
   expect(itemLimitationLookup({found:true,receipt},'retained').receipt).toMatchObject(receipt);
   expect(()=>itemLimitationLookup({found:true,receipt:{...receipt,revision:undefined}},'retained')).toThrow();
 });
 it('preserves terminal review history and denies unsafe reopening',()=>{
   expect(readItemLimitation(state,'read').limitation?.status).toBe('CHANGES_REQUIRED');
   expect(()=>readItemLimitation({...state,canReviewLimitation:true},'read')).toThrow();
   expect(()=>readItemLimitation({...state,nativeTbItemLimitationOnly:false},'read')).toThrow();
 });
});
