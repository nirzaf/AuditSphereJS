import { describe,expect,it } from 'vitest';
import { exactOutcome,sampleInfo,verifyTbBasis } from './native-tb-account-sampling-contracts';
const id='10000000-0000-4000-8000-000000000001',id2='10000000-0000-4000-8000-000000000002';
const basis={scheduleId:null,datasetId:id,sourceDecisionId:id2,currency:'QAR',entity:'Synthetic entity',sourceDigest:'a'.repeat(64),
 rowCount:2,signedTotal:'0.000000',absoluteTotal:'200000.000000',residual:'0.000000',rows:[
  {sourceRowId:id,stableRowId:'001',sourceLine:1,accountCode:'001',accountName:'Cash',signedAmount:'100000.000000',currency:'QAR'},
  {sourceRowId:id2,stableRowId:'002',sourceLine:2,accountCode:'002',accountName:'Capital',signedAmount:'-100000.000000',currency:'QAR'}
 ]};
const key={method:'KEY_ITEM',populationCount:2,populationSignedTotal:'0.000000',populationAbsoluteTotal:'200000.000000',selectedCount:2,
 selectedAbsoluteTotal:'200000.000000',coveragePercent:'100.000000',items:[
  {stableRowId:'001',signedAmount:'100000.000000',absoluteAmount:'100000.000000',inclusionReason:'Exact key item',cumulativeAbsoluteAmount:'100000.000000'},
  {stableRowId:'002',signedAmount:'-100000.000000',absoluteAmount:'100000.000000',inclusionReason:'Exact key item',cumulativeAbsoluteAmount:'200000.000000'}
 ]};
describe('native accepted trial balance account sampling',()=>{
 it('keeps the canonical review basis and request hash distinct',()=>{
  const p={nativeTbAccountSamplingOnly:true,previewDigest:'1'.repeat(64),reviewBasis:'2'.repeat(64),sourceDigest:basis.sourceDigest,outcome:key};
  expect(sampleInfo(p,'preview').reviewBasis).toBe(p.reviewBasis);
  expect(()=>sampleInfo({...p,reviewBasis:p.previewDigest},'preview')).toThrow();
  expect(()=>sampleInfo({...p,reviewBasis:undefined},'preview')).toThrow();
 });
 it('verifies a complete 500-row source and selection, not silent truncation or 501 inputs',()=>{
  const rows=Array.from({length:500},(_,i)=>({...basis.rows[0],
   sourceRowId:'10000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),stableRowId:String(i+1),
   sourceLine:i+1,signedAmount:i<250?'1.000000':'-1.000000'}));
  const all={...basis,rowCount:500,absoluteTotal:'500.000000',rows};
  expect(verifyTbBasis(all,'basis').rows).toHaveLength(500);
  expect(()=>verifyTbBasis({...all,rows:[...rows,rows[0]]},'basis')).toThrow();
  const outcome={...key,populationCount:500,selectedCount:500,populationAbsoluteTotal:'500.000000',selectedAbsoluteTotal:'500.000000',
   items:rows.map((row,i)=>({...key.items[0],stableRowId:row.stableRowId,signedAmount:row.signedAmount,
    absoluteAmount:'1.000000',cumulativeAbsoluteAmount:String(i+1)+'.000000'}))};
  expect(exactOutcome(outcome,'outcome','1.000000').items).toHaveLength(500);
  expect(()=>exactOutcome({...outcome,populationCount:501},'outcome','1.000000')).toThrow();
 });
 it('retains sign, exact absolute total, source row order and inclusive threshold',()=>{
  expect(verifyTbBasis(basis,'basis').signedTotal).toBe('0.000000');
  expect(exactOutcome(key,'outcome','100000.000000').items[1]?.signedAmount).toBe('-100000.000000');
 });
 it('rejects moving the threshold, duplicated rows and fake benefit ratios',()=>{
  expect(()=>exactOutcome(key,'outcome','100000.000001')).toThrow();
  expect(()=>exactOutcome({...key,coveragePercent:'100.000001'},'outcome','100000.000000')).toThrow();
  expect(()=>verifyTbBasis({...basis,rows:[basis.rows[0],basis.rows[0]]},'basis')).toThrow();
 });
});
