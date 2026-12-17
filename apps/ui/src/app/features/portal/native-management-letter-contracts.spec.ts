import { describe,expect,it } from 'vitest';
import { decodeSharedManagementDrafts,draftReceiptLookup } from './native-management-letter-contracts';
const id='10000000-0000-4000-8000-000000000001',review='10000000-0000-4000-8000-000000000002';
const draft={deliverableId:id,reviewId:review,kind:'MANAGEMENT_LETTER',title:'Unsigned draft',version:'1',sha256:'a'.repeat(64),
 byteCount:1200,fileName:'management-letter-'+id+'-v1.docx',downloadPath:'/api/ui/portal/documents/'+review+'/download',
 sharedAt:'2026-12-17T00:00:00Z',acknowledgedAt:null,comments:[],context:{clientName:'Synthetic',serviceRoute:'FSA',periodStart:'2026-01-01',periodEnd:'2026-12-31'}};
const list={nativeUnsignedManagementLetterOnly:true,documents:[draft],signedLetters:null,bundles:null};
describe('scoped unsigned management draft',()=>{
 it('admits exact shared stored artifact only',()=>expect(decodeSharedManagementDrafts(list,'draft').documents[0]?.sha256).toHaveLength(64));
 it('rejects signature and bundle placeholders, unsafe download paths, and false acknowledgments with open comments',()=>{
  expect(()=>decodeSharedManagementDrafts({...list,signedLetters:[]},'draft')).toThrow();
  expect(()=>decodeSharedManagementDrafts({...list,documents:[{...draft,downloadPath:'/api/deliverables/'+id+'/download'}]},'draft')).toThrow();
  expect(()=>decodeSharedManagementDrafts({...list,documents:[{...draft,acknowledgedAt:draft.sharedAt,
    comments:[{commentId:id,bodySha256:'a'.repeat(64),body:'Open comment',fromClient:true,resolution:null}]}]},'draft')).toThrow();
 });
 it('rejects a purported actor receipt without actual retained state',()=>expect(()=>draftReceiptLookup({found:true,receipt:null},'receipt')).toThrow());
});
