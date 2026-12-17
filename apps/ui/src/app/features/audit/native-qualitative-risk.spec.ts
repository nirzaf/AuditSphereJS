import { describe, expect, it } from 'vitest';
import { decodeQualitativePreview, decodeQualitativeRisks } from './native-qualitative-risk-contracts';

const e = '587635b8-c0e9-4339-9a3b-132e1052791c', r = '43e6348a-a91f-4e78-ab94-ab0343733d74';
const a = 'd210a07f-07c1-4339-bad2-944eaed83974', b = 'c9f0dde3-2510-4fc7-939a-00ebf854d98f';
const origin = {area:'Synthetic area',assertion:'Occurrence',description:'Synthetic facts',drivers:'Staff judgement',
  significance:'SIGNIFICANT',response:'Examine scoped records'};
const assessment = {id:b,likelihood:3,magnitude:3,fraud:false,criticalEstimate:false,rationale:'Qualitative drivers',band:'RED',assessedByUserId:a};
const before = {riskId:r,revision:'2',origin,assessment,clearance:null,owner:null};
const response = {nativeQualitativeRisk:true,engagementId:e,canCreate:true,owners:[],
  items:[{...before,canClear:true,canAssess:false,canAssign:false}]};
const proof = {nativeQualitativeRisk:true,engagementId:e,requestId:a,riskId:r,action:'PARTNER_REVIEW',expectedRevision:'2',
  reviewBasis:'a'.repeat(64),requestHash:'b'.repeat(64),fields:{note:'Independent review'},before,canProceed:true,
  resultFacts:{...before,revision:'3',clearance:{id:null,assessmentId:b,partnerUserId:e,note:'Independent review'}}};

describe('native qualitative risk contracts', () => {
  it('keeps the red assessment separate and requires actual current clearance for an assignment', () => {
    expect(decodeQualitativeRisks(response,'root').items[0]?.assessment?.band).toBe('RED');
    expect(() => decodeQualitativeRisks({...response,items:[{...response.items[0],canAssign:true}]},'root')).toThrow();
  });
  it('refuses a missing marker and self-cleared or mismatched assessment proof', () => {
    expect(() => decodeQualitativeRisks({...response,nativeQualitativeRisk:false},'root')).toThrow();
    const clearance = {...proof.resultFacts.clearance,id:e,partnerUserId:a};
    expect(() => decodeQualitativeRisks({...response,items:[{...response.items[0],clearance}]},'root')).toThrow();
    expect(() => decodeQualitativePreview({...proof,resultFacts:{...proof.resultFacts,clearance:{...clearance,assessmentId:r}}},'root')).toThrow();
  });
  it('requires exact before, revision and reviewed partner fields', () => {
    expect(decodeQualitativePreview(proof,'root').resultFacts.clearance?.id).toBeNull();
    expect(() => decodeQualitativePreview({...proof,expectedRevision:'1'},'root')).toThrow();
    expect(() => decodeQualitativePreview({...proof,fields:{note:'Other note'}},'root')).toThrow();
  });
});
