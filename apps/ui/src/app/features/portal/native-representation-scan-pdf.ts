import { guid,nat,obj,sha256,str,type Decoder } from '../../core/decode';

export const scanMaxBytes=10*1024*1024;
const mediaType='application/pdf';
const scanSize:Decoder<number>=(v,p)=>{
 const n=nat(v,p);
 if(n<20||n>scanMaxBytes)throw new Error(p+': exact bounded PDF length required');
 return n;
};
export const scanMeta=obj({scanId:guid,sha256,byteCount:scanSize,fileName:str(100)});
export type ScanMeta=ReturnType<typeof scanMeta>;
export const PDF_PRINTABLE_TYPE=mediaType;

export function validReviewPdf(bytes:Uint8Array){
 if(bytes.length<20||bytes.length>scanMaxBytes)return false;
 const header=new TextDecoder('windows-1252').decode(bytes.subarray(0,10));
 if(!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(header))return false;
 const tail=new TextDecoder('windows-1252').decode(bytes.subarray(Math.max(0,bytes.length-1024)));
 return /%%EOF[\t\n\f\r ]*$/.test(tail);
}
async function exactDigest(raw:ArrayBuffer){
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function reviewSelectedPdf(file:File){
 if(file.type!==mediaType)throw new Error('Select one PDF.');
 scanSize(file.size,'PDF bytes');
 const raw=await file.arrayBuffer();
 if(raw.byteLength!==file.size||!validReviewPdf(new Uint8Array(raw)))throw new Error('The selected file is not a recognizable bounded PDF.');
 return exactDigest(raw);
}
export async function inspectRetainedScan(expected:ScanMeta,signal?:AbortSignal){
 const d=scanMeta(expected,'expected retained PDF');
 if(d.fileName!=='Management-signed-LOR-'+d.scanId+'.pdf')throw new Error('The retained PDF filename is invalid.');
 const response=await fetch('/api/representation-scans/'+d.scanId+'/download',
  {cache:'no-store',credentials:'same-origin',redirect:'error',signal,headers:{Accept:mediaType}});
 const h=response.headers,attachment=h.get('Content-Disposition');
 if(!response.ok||h.get('Content-Type')!==mediaType||h.get('Content-Length')!==String(d.byteCount)||h.get('X-Content-SHA256')!==d.sha256||
    (attachment!=='attachment; filename="'+d.fileName+'"'&&attachment!=='attachment; filename='+d.fileName))
  throw new Error('The retained PDF headers do not match exact scoped proof.');
 const reader=response.body?.getReader();if(!reader)throw new Error('The retained PDF is unavailable.');
 const bytes=new Uint8Array(d.byteCount);
 let offset=0;
 try{
  while(true){
   const chunk=await reader.read();if(chunk.done)break;
   if(offset+chunk.value.byteLength>bytes.length){await reader.cancel();throw new Error('Retained PDF exceeded its approved length.');}
   bytes.set(chunk.value,offset);offset+=chunk.value.byteLength;
  }
 }finally{reader.releaseLock();}
 if(offset!==bytes.length||!validReviewPdf(bytes)||await exactDigest(bytes.buffer)!==d.sha256)throw new Error('The PDF did not match its retained bytes.');
 return new Blob([bytes],{type:mediaType});
}
export function downloadRetainedScan(blob:Blob,fileName:string){
 const href=URL.createObjectURL(blob),link=document.createElement('a');link.href=href;link.download=fileName;link.click();
 setTimeout(()=>URL.revokeObjectURL(href),1000);
}
