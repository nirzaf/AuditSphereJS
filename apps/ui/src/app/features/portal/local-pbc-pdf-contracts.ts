import { bool,guid,instant,nat,nullable,obj,oneOf,sha256,str } from '../../core/decode';

export const MAX_PBC_PDF=8*1024*1024;
export const MAX_PBC_CHUNK=512*1024;
export const uploadState=oneOf('STARTED','CHUNKING','STAGED');
const noDispatch=(v:unknown,p:string):false=>{if(v!==false)throw new Error(p+': unsupported dispatch');return false;};
const shape=obj({uploadIntentId:guid,pbcRequestId:guid,fileName:str(120),contentType:oneOf('application/pdf'),
  state:uploadState,receivedByteCount:nat,declaredByteCount:nat,revision:nat,sha256,canComplete:bool,canDownload:bool,canDecide:bool,
  decision:nullable(obj({decision:oneOf('ACCEPTED','RETURNED'),reason:nullable(str(2000)),decidedAt:instant,documentId:nullable(guid)})),
  transferDispatchEnabled:noDispatch});
export function decodeLocalPbcPdf(v:unknown,p:string) {
  const x=shape(v,p);
  if(!x.revision||x.fileName.includes('..')||!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,111}\.pdf$/i.test(x.fileName)||
    x.declaredByteCount<1||x.declaredByteCount>MAX_PBC_PDF||x.receivedByteCount>x.declaredByteCount||
    (x.state==='STARTED'&&x.receivedByteCount!==0)||
    (x.state==='STAGED'&&x.receivedByteCount!==x.declaredByteCount)||
    (x.canComplete&&(x.state!=='CHUNKING'||x.receivedByteCount!==x.declaredByteCount))||
    (x.canDecide&&(x.state!=='STAGED'||!!x.decision))||(!!x.decision&&(x.state!=='STAGED'||(x.decision.decision==='RETURNED')!==!!x.decision.reason))||
    (x.canDownload&&x.state!=='STAGED')||(x.canDownload&&x.canComplete))
    throw new Error(p+': inconsistent exact local upload');
  return x;
}
export type LocalPbcPdf=ReturnType<typeof decodeLocalPbcPdf>;
const transfer={uploadIntentId:guid,pbcRequestId:guid,state:uploadState,receivedByteCount:nat,revision:nat};
export const decodePbcStart=obj({...transfer,capability:sha256});
export const decodePbcResume=obj({...transfer,nextChunkIndex:nat,capability:sha256});
export const decodePbcChunk=obj({uploadId:guid,chunkIndex:nat,offset:nat,byteCount:nat,state:uploadState});
export const decodePbcComplete=obj({...transfer,capability:(v:unknown,p:string):null=>{
  if(v!==null)throw new Error(p+': staff must not receive upload capability');return null;
}});
export function decodeLocalUploadAvailability(raw:unknown,p:string) {
  const data=obj({nativeLocalPbcPdfAvailable:(v:unknown)=>v===true,attachmentsAvailable:(v:unknown)=>v===true,
    localPdfUpload:nullable(decodeLocalPbcPdf)})(raw,p);
  if((data.attachmentsAvailable&&!data.nativeLocalPbcPdfAvailable)||(!data.nativeLocalPbcPdfAvailable&&data.localPdfUpload))
    throw new Error(p+': unsupported upload scope');
  return data;
}
export async function pbcBinaryHash(bytes:ArrayBuffer){
  const buffer=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(buffer),v=>v.toString(16).padStart(2,'0')).join('');
}
