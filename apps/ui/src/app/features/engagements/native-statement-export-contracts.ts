import { arr,bool,dec,guid,nat,obj,sha256,str } from '../../core/decode';

const mustTrue=(v:unknown,p:string):true=>{if(v!==true)throw new Error(p+': unavailable native scope');return true;};
const maybeNull=(v:unknown,p:string):null=>{if(v!==null)throw new Error(p+': procedures are not in this projection');return null;};
const nonblank=(n:number)=>(v:unknown,p:string)=>{const s=str(n)(v,p);if(!s.trim())throw new Error(p+': expected text');return s;};
const f6=(v:unknown,p:string)=>{const s=dec(v,p);if(!/^-?(?:0|[1-9]\d{0,20})\.\d{6}$/.test(s))throw new Error(p+': unsupported amount precision');return s;};
const line=obj({destinationCode:nonblank(100),statementSection:nonblank(100),auditArea:nonblank(500),amount:f6,sourceAccountCount:nat,
  sourceAccounts:arr(nonblank(100),10000),procedures:maybeNull});
const section=obj({title:nonblank(200),totalLabel:nonblank(200),total:f6,lines:arr(line,2000)});
const shape=obj({nativeUnadjustedStatementOnly:mustTrue,engagementId:guid,mappingVersionId:guid,mappingVersion:nat,
  basisRevision:sha256,datasetDigest:sha256,currency:str(3),profitOrLoss:section,financialPosition:section,balances:bool});
export const decodeNativeStatementDrilldown=(raw:unknown,p:string)=>{
  const x=shape(raw,p);
  if(!x.mappingVersion||!/^[A-Z]{3}$/.test(x.currency))throw new Error(p+': wrong mapping context');
  for(const part of [x.profitOrLoss,x.financialPosition]){
    const keys=part.lines.map(l=>l.statementSection+'\0'+l.destinationCode);
    if(new Set(keys).size!==keys.length||part.lines.some(l=>l.sourceAccounts.length<1||
      l.sourceAccountCount!==l.sourceAccounts.length||new Set(l.sourceAccounts).size!==l.sourceAccounts.length))
      throw new Error(p+': duplicate or incomplete native account identities');
  }
  return x;
};
export const nativeContributionCsvHeader='engagement_id,mapping_id,mapping_version,dataset_id,dataset_digest,basis_revision,period_start,period_end,currency,statement,line,section,account_code,account_name,contribution,line_total,statement_total';
