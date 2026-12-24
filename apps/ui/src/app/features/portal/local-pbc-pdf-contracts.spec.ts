import { describe,expect,it } from 'vitest';
import {decodeLocalPbcPdf,decodePbcChunk,decodePbcComplete} from './local-pbc-pdf-contracts';
const id='70fc555e-42a4-4dd9-b0ad-43b9b94bba0b',request='bb6fc3b3-7174-4c27-b57a-0019d01324a1';
const row={uploadIntentId:id,pbcRequestId:request,fileName:'synthetic.pdf',contentType:'application/pdf',state:'CHUNKING',
  revision:2,receivedByteCount:100,declaredByteCount:100,canComplete:true,canDownload:false,canDecide:false,decision:null,transferDispatchEnabled:false,sha256:'a'.repeat(64)};
describe('native local PDF proof gates',()=>{
  it('fails closed for incomplete, dispatched, oversized, or nonlocal artifacts',()=>{
    expect(decodeLocalPbcPdf(row,'row').canComplete).toBe(true);
    expect(()=>decodeLocalPbcPdf({...row,receivedByteCount:99},'row')).toThrow();
    expect(()=>decodeLocalPbcPdf({...row,transferDispatchEnabled:true},'row')).toThrow();
    expect(()=>decodeLocalPbcPdf({...row,canDownload:true},'row')).toThrow();
    expect(()=>decodeLocalPbcPdf({...row,fileName:'wrong..pdf'},'row')).toThrow();
    expect(()=>decodeLocalPbcPdf({...row,receivedByteCount:9000000,declaredByteCount:9000000},'row')).toThrow();
  });
  it('takes a decision only on a checked file, and a return only with its reason',()=>{
    const checked={...row,state:'STAGED',canComplete:false},decidedAt='2026-12-24T20:00:00.000Z';
    expect(decodeLocalPbcPdf({...checked,canDecide:true},'row').canDecide).toBe(true);
    expect(()=>decodeLocalPbcPdf({...row,canDecide:true},'row')).toThrow();
    const returned={decision:'RETURNED',reason:'Page 2 is missing.',decidedAt,documentId:null};
    expect(decodeLocalPbcPdf({...checked,decision:returned},'row').decision?.reason).toBe('Page 2 is missing.');
    expect(()=>decodeLocalPbcPdf({...checked,decision:{...returned,reason:null}},'row')).toThrow();
    expect(()=>decodeLocalPbcPdf({...checked,canDecide:true,decision:returned},'row')).toThrow();
  });
  it('never accepts a browser capability on the staff completion receipt',()=>{
    expect(decodePbcComplete({...row,state:'STAGED',capability:null},'receipt').capability).toBeNull();
    expect(()=>decodePbcComplete({...row,state:'STAGED',capability:'b'.repeat(64)},'receipt')).toThrow();
    expect(decodePbcChunk({uploadId:id,chunkIndex:0,offset:0,byteCount:100,state:'CHUNKING'},'receipt').offset).toBe(0);
  });
});
