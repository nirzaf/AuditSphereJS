import { describe,expect,it } from 'vitest';
import { portalPbcDetail,portalPbcHistory,portalTextRequestSummary,staffPbcInbox } from './portal-text-pbc-contracts';
const a='70fc555e-42a4-4dd9-b0ad-43b9b94bba0b';
const markers={nativePortalTextPbcOnly:true,attachmentsAvailable:false,notificationDispatchEnabled:false,uploads:null,hasMoreUploads:null};
const detail={...markers,id:a,area:'Client documents',objective:'Synthetic text request',instructions:'Reviewed in app',
  dueDate:'2026-12-30',state:'Sent',conversationRevision:'0',revision:'2',canReply:true,canUpload:false,canDelegate:false,
  canManageDelegations:false,delegations:null,candidates:null,acceptance:null,firstSignIn:{completed:true}};
const history={...markers,requestId:a,uploadPage:0,conversationPage:0,pageSize:25,conversationRevision:'0',hasMoreConversation:false,conversation:[]};
describe('native portal text only',()=>{
  it('requires explicit redaction and rejects claimed attachment authority or delivery',()=>{
    expect(portalPbcDetail(detail,'detail').canReply).toBe(true);
    expect(()=>portalPbcDetail({...detail,canUpload:true},'detail')).toThrow();
    expect(()=>portalPbcDetail({...detail,notificationDispatchEnabled:true},'detail')).toThrow();
    expect(()=>portalPbcDetail({...detail,uploads:[]},'detail')).toThrow();
    expect(()=>portalPbcDetail({...detail,firstSignIn:{completed:false}},'detail')).toThrow();
    expect(portalPbcHistory(history,'history').conversation).toEqual([]);
    expect(()=>portalPbcHistory({...history,hasMoreUploads:false},'history')).toThrow();
  });
  it('lists a request whether or not it takes a document',()=>{
    const row={id:a,area:'Client documents',objective:'Synthetic text request',dueDate:'2026-12-30',periodStart:'2026-01-01',periodEnd:'2026-12-31',
      state:'Sent',delegated:false,clarificationReason:null,clarificationReasonTruncated:false,canWrite:true,canUpload:true,canReply:true};
    expect(portalTextRequestSummary(row,'row').canUpload).toBe(true);
    expect(portalTextRequestSummary({...row,canUpload:false},'row').canUpload).toBe(false);
    expect(()=>portalTextRequestSummary({...row,canUpload:'yes'},'row')).toThrow();
    expect(()=>portalTextRequestSummary({...row,delegated:true},'row')).toThrow();
  });
  it('does not accept a generic staff PBC workspace',()=>{
    expect(()=>staffPbcInbox({engagementId:a},'staff')).toThrow();
  });
});
