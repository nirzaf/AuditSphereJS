import { UiError } from '../../platform/ui-errors.js';
export const REPRESENTATION_PDF_MAX=10*1024*1024;
const maxEnvelope=REPRESENTATION_PDF_MAX+16*1024;
const boundary=/^[A-Za-z0-9'()+_,.\/:=?-]{1,70}$/;
const safeName=/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,110}\.pdf$/i;
const digest=/^[a-f0-9]{64}$/;
type PartBase={fieldname:string;fieldnameTruncated?:boolean;valueTruncated?:boolean};
type FilePart=PartBase&{type:'file';filename:string;mimetype:string;file:AsyncIterable<Buffer>&{truncated?:boolean}};
type FieldPart=PartBase&{type:'field';value:unknown};
export type RepresentationMultipartRequest={
 headers:Record<string,string|string[]|undefined>;
 isMultipart?:()=>boolean;
 parts?:(options:{limits:{fileSize:number;files:number;fields:number;parts:number;fieldSize:number;fieldNameSize:number;headerPairs:number}})=>AsyncIterable<FilePart|FieldPart>;
};
const bad=()=>new UiError(400,'request.invalid');
const large=()=>new UiError(413,'request.too-large');
export function assertRepresentationMultipartEnvelope(req:RepresentationMultipartRequest){
 const h=req.headers,m=h['content-type'],l=h['content-length'];
 if(typeof m!=='string'||m.length>112||!req.isMultipart?.()||typeof req.parts!=='function')throw bad();
 const matched=/^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^\s;]+))$/i.exec(m);
 if(!matched||!boundary.test(matched[1]??matched[2]??''))throw bad();
 if(h['transfer-encoding']!==undefined||h['content-encoding']!==undefined&&h['content-encoding']!=='identity')throw bad();
 if(typeof l!=='string'||!/^[1-9][0-9]{0,8}$/.test(l))throw bad();
 if(Number(l)>maxEnvelope)throw large();
}
export async function readRepresentationMultipart(req:RepresentationMultipartRequest) {
 assertRepresentationMultipartEnvelope(req);
 let expectedHash:string|undefined,signatory:string|undefined,bytes:Buffer|undefined,count=0;
 try{
  // Passing limits here applies only to this exact route; one unit of headroom ensures duplicates or
  // excess parts cannot be silently hidden by a parser limit that fires at equality.
  for await(const p of req.parts!({limits:{fileSize:REPRESENTATION_PDF_MAX+1,files:2,fields:3,parts:4,
    fieldSize:1024,fieldNameSize:32,headerPairs:16}})){
   if(++count>3||p.fieldnameTruncated||p.valueTruncated)throw bad();
   if(p.type==='file'){
    if(bytes||p.fieldname!=='file'||p.mimetype!=='application/pdf'||!safeName.test(p.filename)||p.filename.includes('..'))throw bad();
    const chunks:Buffer[]=[];let n=0;
    for await(const chunk of p.file){if(!Buffer.isBuffer(chunk))throw bad();n+=chunk.length;if(n>REPRESENTATION_PDF_MAX)throw large();chunks.push(chunk);}
    if(p.file.truncated)throw large();
    if(n<32)throw bad();bytes=Buffer.concat(chunks,n);
    continue;
   }
   if(typeof p.value!=='string')throw bad();
   if(p.fieldname==='expectedHash'&&expectedHash===undefined&&digest.test(p.value))expectedHash=p.value;
   else if(p.fieldname==='signatory'&&signatory===undefined){
    const candidate=p.value.trim();
    if(candidate.length<2||candidate.length>200||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(candidate))throw bad();
    signatory=candidate;
   }else throw bad();
  }
 }catch(e){
  if(e instanceof UiError)throw e;
  const error=e as {code?:string;statusCode?:number};
  if(error?.statusCode===413||error?.code==='FST_REQ_FILE_TOO_LARGE')throw large();
  if(error?.statusCode===400||error?.statusCode===415||error?.code?.startsWith('FST_')||
     (e instanceof Error&&e.name==='Error'))throw bad();
  throw e;
 }
 if(count!==3||!bytes||!expectedHash||!signatory||bytes.subarray(0,5).toString('ascii')!=='%PDF-')throw bad();
 return {expectedHash,signatory,bytes};
}
