import { describe,expect,it } from 'vitest';
import { decodeNativePublishedJournalQueue } from './journal-management-contracts';
const row={id:'70fc555e-42a4-4dd9-b0ad-43b9b94bba0b',number:'DEMO',revision:4,purpose:'AUDIT',status:'Draft',currency:'QAR'};
const page={nativePublishedJournalOnly:true,items:[row],page:0,hasMore:false};
describe('current published client journal queue',()=>{
  it('accepts only its explicit bounded draft subset',()=>{
    expect(decodeNativePublishedJournalQueue(page).items[0]?.id).toBe(row.id);
    expect(()=>decodeNativePublishedJournalQueue({...page,nativePublishedJournalOnly:false})).toThrow();
    expect(()=>decodeNativePublishedJournalQueue({...page,hasMore:true})).toThrow();
    expect(()=>decodeNativePublishedJournalQueue({...page,items:[row,row]})).toThrow();
    expect(()=>decodeNativePublishedJournalQueue({...page,items:[{...row,status:'Posted'}]})).toThrow();
  });
});
