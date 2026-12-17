import { describe,expect,it } from 'vitest';
import { delegatedDetail,delegationLookup,delegationSummary } from './pbc-summary-delegation-contracts';
const id='10000000-0000-4000-8000-000000000001';
describe('summary-only portal scopes',()=>{
  const view={nativeTextDelegatedSummaryOnly:true,id,summary:'Approved summary only',dueDate:'2026-12-30'};
  it('admits an exact safe four-field delegated detail',()=>expect(delegatedDetail(view,'detail').id).toBe(id));
  it('rejects full request fields, including a null conversation or upload field',()=>{
    for(const key of ['objective','conversation','uploads','canReply','candidates','finance'])
      expect(()=>delegatedDetail({...view,[key]:null},'detail')).toThrow();
    expect(()=>delegatedDetail({...view,nativeTextDelegatedSummaryOnly:false},'detail')).toThrow();
  });
  it('rejects unexpected control characters and oversized summary text',()=>{
    expect(()=>delegationSummary('One\nTwo','summary')).toThrow();
    expect(()=>delegationSummary(' '.repeat(501),'summary')).toThrow();
  });
  it('rejects inconsistent acknowledgement shape',()=>expect(()=>delegationLookup({found:true,receipt:null},'lookup')).toThrow());
});
