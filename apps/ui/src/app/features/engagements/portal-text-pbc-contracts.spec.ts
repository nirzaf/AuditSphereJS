import { describe,expect,it } from 'vitest';
import { portalPbcDetail,portalPbcHistory,staffPbcInbox } from './portal-text-pbc-contracts';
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
  it('does not accept a generic staff PBC workspace',()=>{
    expect(()=>staffPbcInbox({engagementId:a},'staff')).toThrow();
  });
});
