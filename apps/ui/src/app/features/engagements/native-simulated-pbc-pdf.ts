import {MAX_PBC_PDF,pbcBinaryHash} from '../portal/local-pbc-pdf-contracts';

export interface SimulatedFilePin { uploadIntentId:string;sha256:string;byteCount:number }
/** Validates response metadata and bounded raw bytes before any document is offered to the reviewer. */
export async function verifiedSimulatedPbcBytes(response:Response,pin:SimulatedFilePin):Promise<ArrayBuffer>{
 if(!response.ok||!Number.isSafeInteger(pin.byteCount)||pin.byteCount<5||pin.byteCount>MAX_PBC_PDF||
    !/^[a-f0-9]{64}$/.test(pin.sha256)||
    response.headers.get('content-type')?.split(';')[0]!=='application/pdf'||
    !/^attachment(?:;|$)/i.test(response.headers.get('content-disposition')??'')||
    response.headers.get('x-pbc-upload-id')!==pin.uploadIntentId||
    response.headers.get('x-content-sha256')!==pin.sha256||
    response.headers.get('content-length')!==String(pin.byteCount)||!response.body)throw new Error('Unverified simulated PDF');
 const bytes=new Uint8Array(pin.byteCount);
 let count=0;
 const pipe=response.body.getReader();
 try {
  for(;;){
   const item=await pipe.read();if(item.done)break;
   if(count+item.value.byteLength>bytes.byteLength)throw new Error('PDF exceeded reviewed byte count');
   bytes.set(item.value,count);count+=item.value.byteLength;
  }
 }catch(error){void pipe.cancel().catch(()=>{});throw error;}finally{pipe.releaseLock();}
 if(count!==pin.byteCount||new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-'||
    await pbcBinaryHash(bytes.buffer)!==pin.sha256)throw new Error('Downloaded bytes did not match the exact simulated review evidence');
 return bytes.buffer;
}
