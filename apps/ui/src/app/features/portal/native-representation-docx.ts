import { guid, nat, obj, sha256, str, type Decoder } from '../../core/decode';

export const representationMime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const representationLimit=524288;
const fileName:Decoder<string>=(v,p)=>{
  const name=str(120)(v,p);
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,114}\.docx$/.test(name)||name.includes('..'))throw new Error(p+': safe DOCX filename required');
  return name;
};
const size:Decoder<number>=(v,p)=>{const n=nat(v,p);if(n<200||n>representationLimit)throw new Error(p+': unexpected DOCX size');return n;};
export const representationArtifact=obj({deliverableId:guid,sha256,fileName,byteCount:size});
export type RepresentationArtifact=ReturnType<typeof representationArtifact>;
export function representationPath(artifact:RepresentationArtifact,reviewId?:string){
  return reviewId?'/api/ui/portal/native-representations/'+guid(reviewId,'review ID')+'/download':
    '/api/ui/deliverables/'+artifact.deliverableId+'/native-representation/download';
}
export async function verifyRepresentationBytes(artifact:RepresentationArtifact,reviewId?:string,signal?:AbortSignal){
  const exact=representationArtifact(artifact,'expected DOCX'),path=representationPath(exact,reviewId);
  const response=await fetch(path,{cache:'no-store',credentials:'same-origin',redirect:'error',signal,headers:{Accept:representationMime}});
  const h=response.headers,attachment=h.get('Content-Disposition');
  if(!response.ok||h.get('Content-Type')!==representationMime||h.get('Content-Length')!==String(exact.byteCount)||
     h.get('X-Content-SHA256')!==exact.sha256||
     attachment!=='attachment; filename="'+exact.fileName+'"'&&attachment!=='attachment; filename='+exact.fileName)
    throw new Error('The retained DOCX identity could not be verified.');
  const stream=response.body?.getReader();
  if(!stream)throw new Error('The retained DOCX is unavailable.');
  const bytes=new Uint8Array(exact.byteCount);
  let offset=0;
  try{
    while(true){
      const chunk=await stream.read();if(chunk.done)break;
      if(offset+chunk.value.byteLength>bytes.length){await stream.cancel();throw new Error('DOCX exceeded the retained size.');}
      bytes.set(chunk.value,offset);offset+=chunk.value.byteLength;
    }
  }finally{stream.releaseLock();}
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  if(offset!==bytes.length||digest!==exact.sha256||bytes[0]!==80||bytes[1]!==75||bytes[2]!==3||bytes[3]!==4)
    throw new Error('The exact unsigned DOCX bytes did not match.');
  return new Blob([bytes],{type:representationMime});
}
export function downloadRepresentation(blob:Blob,fileName:string){
  const href=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=href;link.download=fileName;link.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}
