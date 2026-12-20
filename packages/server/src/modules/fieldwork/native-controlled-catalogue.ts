import { raiseNativeCatalogueError } from './native-catalogue-error.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

type Actor = Pick<StaffSessionActor,'firmId'|'userId'|'sessionId'|'generation'>;
type Data = Record<string,unknown>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hex=/^[a-f0-9]{64}$/i;
const slug=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const invalid=()=>new UiError(400,'request.invalid');

export function catalogueId(value:unknown) {
  if (typeof value!=='string'||!uuid.test(value)||value==='00000000-0000-0000-0000-000000000000') throw invalid();
  return value.toLowerCase();
}
const digest=(value:unknown)=>{
  if (typeof value!=='string'||!hex.test(value.trim())) throw invalid();
  return value.trim().toLowerCase();
};
function only(value:unknown, keys:string[], optional=false): Data {
  if (!value || typeof value!=='object'||Array.isArray(value)) throw invalid();
  const data=value as Data;
  if ((!optional && Object.keys(data).length!==keys.length)||Object.keys(data).some(k=>!keys.includes(k))) throw invalid();
  return data;
}
const version=(value:unknown)=>{
  if (typeof value!=='string'||!slug.test(value.trim())) throw invalid();
  return value.trim();
};
const bounded=(value:unknown,max:number,empty=false)=>{
  if (typeof value!=='string') throw invalid();
  const x=value.trim();
  if ((!empty && !x)||x.length>max||/[\u0000-\u001f\u007f]/u.test(x)) throw invalid();
  return x;
};

export async function readNativeControlledCatalogue(a:Actor,raw:unknown,id?:string,section?:string) {
  const isSection=id!==undefined;
  const q=only(raw,isSection?['search','page']:['version'],true);
  const term=isSection ? q.search===undefined?null:bounded(q.search,200,true)||null
    : q.version===undefined||q.version===''?null:version(q.version);
  const v=id===undefined?null:catalogueId(id);
  if (isSection && (typeof section!=='string'||!/^([1-9]|1[0-9]|20)$/.test(section))) throw invalid();
  const n=isSection?Number(section):null;
  const page=q.page===undefined?'1':q.page;
  if (typeof page!=='string'||!(/^[1-5]$/).test(page)) throw invalid();
  const kind=!isSection?'LIBRARY':page==='1'?'SECTION':'SECTION:'+page;
  try {
    const [r]=await db.$queryRaw<{value:Data}[]>`SELECT public.native_ctl_catalogue_read(
      ${a.firmId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${BigInt(a.generation)}::bigint,
      ${kind}::text,${v}::uuid,${n}::int,${term}::text) AS value`;
    if (!r?.value) throw new UiError(409,'gate.blocked');
    return r.value;
  } catch (e) {
    // Source GetLibraryAsync answers an empty library to an authorized reader when the firm has no programme.
    // The database authorizes the actor (42501 only) before it looks up the policy, so a missing policy here is
    // an authorized reader with nothing to read. Without a policy nothing can be prepared or published.
    if (kind==='LIBRARY' && missingPolicy(e))
      return { canPrepare:false, canPublish:false, canPublishSelected:false, versions:[], selectedVersion:null, sections:[] };
    raiseNativeCatalogueError(e);
  }
}
function missingPolicy(error:unknown) {
  try { raiseNativeCatalogueError(error); }
  catch (mapped) { return mapped instanceof UiError && mapped.getStatus()===404; }
}
export async function writeNativeControlledCatalogue(a:Actor,raw:unknown,id?:string) {
  const publication=id!==undefined;
  const v=publication?catalogueId(id):null;
  const body=only(raw,publication?['expectedContentDigest','publicationReviewReference','reviewed','commandId']:
    ['version','sourceHash','reviewed','commandId']);
  if (body.reviewed!==true) throw invalid();
  const q=catalogueId(body.commandId);
  const fields=publication?{programVersionId:v,expectedContentDigest:digest(body.expectedContentDigest),
      publicationReviewReference:bounded(body.publicationReviewReference,200)}:
    {version:version(body.version),sourceHash:digest(body.sourceHash)};
  try {
    const [r]=await db.$queryRaw<{value:Data}[]>`SELECT public.native_ctl_catalogue_write(
      ${a.firmId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${BigInt(a.generation)}::bigint,
      ${q}::uuid,${publication?'PUBLISH':'PREPARE'}::text,${v}::uuid,true,${JSON.stringify(fields)}::jsonb) AS value`;
    if (!r?.value) throw new UiError(409,'gate.blocked');
    return r.value;
  } catch (e) { raiseNativeCatalogueError(e); }
}
export async function readNativeControlledCatalogueReceipt(a:Actor,id:string,raw:unknown) {
  only(raw,[],true);
  const q=catalogueId(id);
  try {
    const [r]=await db.$queryRaw<{value:Data}[]>`SELECT public.native_ctl_catalogue_receipt(
      ${a.firmId}::uuid,${a.userId}::uuid,${a.sessionId}::uuid,${BigInt(a.generation)}::bigint,${q}::uuid) AS value`;
    if (!r?.value) throw new UiError(409,'gate.blocked');
    return r.value;
  } catch (e) { raiseNativeCatalogueError(e); }
}
