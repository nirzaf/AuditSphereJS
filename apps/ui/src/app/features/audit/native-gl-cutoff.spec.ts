import { describe, expect, it } from 'vitest';
import { glCutProof, glCutState, glUnits } from './native-gl-cutoff-contracts';

const id = (n: number) => `1b7a0000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const digest = 'f'.repeat(64);
const flags = { nativeGlCutOffOnly:true, documentArtifactVerified:false, shippingEvidenceAvailable:false,
  balancesReconciled:false, cutOffClearanceAvailable:false };
const dates = { periodEndDate:'2026-12-31', transactionDate:'2026-12-31', documentDate:'2027-01-02' };
const row = { sourceRowId:id(3), journalId:id(2), stableRowId:'SYN-CASH-1', postingDate:dates.transactionDate, documentDate:dates.documentDate,
  signedAmount:'99999.000000', evidenceReference:'local-gl:'+id(3) };
const schedule = { scheduleId:id(4), sourceDigest:digest, status:'APPROVED', periodId:id(7), accountCode:'001', asOfDate:dates.periodEndDate,
  currency:'QAR', populationCount:1, rows:[row], canApprove:false };
const item = {...row,...dates,selectionItemId:id(8),canRecordCutOff:true,cutOff:null,evidenceReferences:[row.evidenceReference]};
const selection = {selectionId:id(5),scheduleId:schedule.scheduleId,procedureId:id(6),status:'REVIEWED',sourceDigest:digest,
  selectedCount:1,canReview:false,items:[item]};
const scope = {...flags,engagementId:id(1),canPrepare:true,canReview:false,eligibleSources:[],schedules:[schedule],procedures:[],selections:[selection]};

describe('native GL booked versus imported reported date only', () => {
  it('preserves signed GL strings and refuses a selected item not pinned to its true reviewed schedule', () => {
    expect(glUnits('-99999.000001')).toBe(99999000001n);
    expect(glCutState(scope,'state').selections[0].items[0].documentDate).toBe('2027-01-02');
    expect(() => glCutState({...scope,shippingEvidenceAvailable:true},'state')).toThrow();
    expect(() => glCutState({...scope,selections:[{...selection,items:[{...item,transactionDate:'2026-12-30'}]}]},'state')).toThrow();
    expect(() => glCutState({...scope,selections:[{...selection,items:[{...item,sourceRowId:id(99)}]}]},'state')).toThrow();
    expect(() => glCutState({...scope,selections:[{...selection,status:'SUBMITTED'}]},'state')).toThrow();
  });

  it('rejects overstated verification and wrong date-discrepancy direction or dates', () => {
    const p = {...flags,action:'RECORD_CUTOFF',engagementId:id(1),requestId:id(9),reviewBasis:digest,requestHash:digest,canProceed:true,
      fields:{},schedule,selection,cutOff:{...dates,selectionItemId:item.selectionItemId,evidenceReferences:item.evidenceReferences,
        periodEndIndicator:'BEFORE_PERIOD_END',isCutOffException:true,revision:1}};
    expect(glCutProof(p,'preview').cutOff?.isCutOffException).toBe(true);
    expect(() => glCutProof({...p,documentArtifactVerified:true},'preview')).toThrow();
    expect(() => glCutProof({...p,cutOff:{...p.cutOff,isCutOffException:false}},'preview')).toThrow();
    expect(() => glCutProof({...p,cutOff:{...p.cutOff,documentDate:'2027-02-29'}},'preview')).toThrow();
  });
});
