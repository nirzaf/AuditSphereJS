import { describe,expect,it } from 'vitest';
import { decodeJournalPublication,decodePublishedJournalSnapshot } from './journal-portal-publication-contracts';
const a='70fc555e-42a4-4dd9-b0ad-43b9b94bba0b',b='883ccf1a-26d8-4ad5-94b1-740dae4b0e10';
const state={nativeJournalPublicationOnly:true,journalId:a,journalRevision:1,canPublish:true,canRevoke:false,
  recipients:[{membershipId:b,displayLabel:'Synthetic portal manager'}],publication:null};
const snapshot={nativePublishedJournalOnly:true,internalEvidenceAvailable:false,journalId:a,clientId:b,engagementId:a,journalNumber:'DEMO',
  revision:1,purpose:'AUDIT',status:'Draft',datasetId:b,datasetRevision:1,datasetDigest:'a'.repeat(64),
  periodStart:'2026-01-01',periodEnd:'2026-12-31',currency:'QAR',reason:null,evidenceReference:null,evidenceMode:'SIGNED_IN',
  totalDebit:'10.000001',totalCredit:'10.000001',lines:[{accountCode:'100',debit:'10.000001',credit:'0.000000'},
    {accountCode:'200',debit:'0.000000',credit:'10.000001'}]};
describe('native exact portal publication',()=>{
  it('requires a positive staff capability projection and unique bounded recipient identities',()=>{
    expect(decodeJournalPublication(state,'state').recipients[0]?.membershipId).toBe(b);
    expect(()=>decodeJournalPublication({...state,nativeJournalPublicationOnly:false},'state')).toThrow();
    expect(()=>decodeJournalPublication({...state,recipients:[...state.recipients,...state.recipients]},'state')).toThrow();
    expect(()=>decodeJournalPublication({...state,canRevoke:true},'state')).toThrow();
  });
  it('requires the exact client-released snapshot, known precise balance, and nil internal details',()=>{
    expect(decodePublishedJournalSnapshot(snapshot,'snapshot').totalDebit).toBe('10.000001');
    expect(()=>decodePublishedJournalSnapshot({...snapshot,totalDebit:'10.000000'},'snapshot')).toThrow();
    expect(()=>decodePublishedJournalSnapshot({...snapshot,reason:'Internal narrative'},'snapshot')).toThrow();
    expect(()=>decodePublishedJournalSnapshot({...snapshot,evidenceMode:'OFFLINE'},'snapshot')).toThrow();
  });
});
