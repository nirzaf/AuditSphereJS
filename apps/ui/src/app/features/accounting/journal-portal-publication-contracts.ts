import { arr, bool, date, dec, guid, int, nullable, obj, oneOf, sha256, str } from '../../core/decode';

export const mustTrue=(v:unknown,p:string):true=>{if(v!==true) throw new Error(p+': missing native scope marker');return true;};
export const mustFalse=(v:unknown,p:string):false=>{if(v!==false) throw new Error(p+': unsupported internal visibility');return false;};
export const mustNull=(v:unknown,p:string):null=>{if(v!==null) throw new Error(p+': internal content must be absent');return null;};
const positive=(v:unknown,p:string)=>{const n=int(v,p);if(n<1) throw new Error(p+': invalid revision');return n;};
const nonBlank=(max:number)=>(v:unknown,p:string)=>{const s=str(max)(v,p);if(!s.trim()) throw new Error(p+': missing text');return s;};
export const publicationAction=oneOf('PUBLISH','REVOKE');
export const decodeJournalPublication=(v:unknown,p:string)=>{
  const x=obj({nativeJournalPublicationOnly:mustTrue,journalId:guid,journalRevision:positive,canPublish:bool,canRevoke:bool,
    recipients:arr(obj({membershipId:guid,displayLabel:nonBlank(300)}),100),
    publication:nullable(obj({id:guid,membershipId:guid,revoked:bool}))
  })(v,p);
  if(new Set(x.recipients.map(r=>r.membershipId)).size!==x.recipients.length||
     (x.canPublish&&(!x.recipients.length||!!x.publication))||
     (x.canRevoke&&(!x.publication||x.publication.revoked))) throw new Error(p+': conflicting publication authority');
  return x;
};
const common={journalId:guid,journalRevision:positive,requestId:guid,membershipId:guid,requestHash:sha256,action:publicationAction};
export const decodeJournalPublicationReceipt=obj({...common,publicationId:guid});
export const decodeJournalPublicationLookup=obj({found:bool,receipt:nullable(decodeJournalPublicationReceipt)});
const snapshotShape=obj({nativePublishedJournalOnly:mustTrue,internalEvidenceAvailable:mustFalse,journalId:guid,clientId:guid,engagementId:guid,
  journalNumber:nonBlank(32),revision:positive,purpose:nonBlank(40),status:oneOf('Draft'),datasetId:guid,datasetRevision:positive,datasetDigest:sha256,
  periodStart:date,periodEnd:date,currency:nonBlank(3),reason:mustNull,evidenceReference:mustNull,evidenceMode:oneOf('SIGNED_IN'),
  totalDebit:dec,totalCredit:dec,lines:arr(obj({accountCode:nonBlank(32),debit:dec,credit:dec}),500)});
export const decodePublishedJournalSnapshot=(v:unknown,p:string)=>{
  const x=snapshotShape(v,p);
  const units=(s:string)=>{if(!/^(0|[1-9][0-9]{0,18})(\.[0-9]{1,6})?$/.test(s)) throw new Error(p+': invalid journal amount');
    const [whole,fraction='']=s.split('.');return BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'));};
  const total=units(x.totalDebit);
  if(x.periodStart>x.periodEnd||!/^[A-Z]{3}$/.test(x.currency)||!x.lines.length||!total||
    units(x.totalCredit)!==total||x.lines.reduce((n,l)=>n+units(l.debit),0n)!==total||
    x.lines.reduce((n,l)=>n+units(l.credit),0n)!==total) throw new Error(p+': unbalanced or incomplete published snapshot');
  return x;
};
export const decodeJournalPublicationPreview=obj({...common,rationale:nonBlank(1000),reviewBasis:sha256,snapshot:decodePublishedJournalSnapshot});
