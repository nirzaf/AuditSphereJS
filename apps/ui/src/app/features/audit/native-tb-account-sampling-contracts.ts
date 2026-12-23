import { arr,bool,guid,instant,nat,nullable,obj,oneOf,sha256,str,type Decoder } from '../../core/decode';
export const trueOnly:Decoder<true>=(v,p)=>{if(v!==true)throw new Error(p+': wrong trial balance sampling scope');return true;};
export const text=(max:number):Decoder<string>=>(v,p)=>{const s=str(max)(v,p);if(!s.trim()||s!==s.trim())throw new Error(p+': expected recorded value');return s;};
export const fixed:Decoder<string>=(v,p)=>{const s=str(32)(v,p);if(!/^-?(?:0|[1-9]\d{0,23})\.\d{6}$/.test(s)||s==='-0.000000')throw new Error(p+': expected signed fixed-six amount');return s;};
export const moneyMinor=(x:string)=>BigInt(x.replace('.',''));
export const abs=(x:bigint)=>x<0n?-x:x;
export const positiveFixed:Decoder<string>=(v,p)=>{const s=fixed(v,p);if(moneyMinor(s)<=0n)throw new Error(p+': threshold must be positive');return s;};
export const currency:Decoder<string>=(v,p)=>{const s=str(3)(v,p);if(!/^[A-Z]{3}$/.test(s))throw new Error(p+': invalid source currency');return s;};
const method=oneOf('KEY_ITEM');
const checkedRow=obj({stableRowId:text(200),signedAmount:fixed,absoluteAmount:positiveFixed,inclusionReason:text(1000),cumulativeAbsoluteAmount:positiveFixed});
const outcome=obj({method,populationCount:nat,populationSignedTotal:fixed,populationAbsoluteTotal:positiveFixed,selectedCount:nat,
 selectedAbsoluteTotal:positiveFixed,coveragePercent:fixed,items:arr(checkedRow,500)});
export function exactOutcome(v:unknown,p:string,threshold:string){
 const r=outcome(v,p),min=moneyMinor(threshold),total=moneyMinor(r.populationAbsoluteTotal),selected=moneyMinor(r.selectedAbsoluteTotal),
   pct=moneyMinor(r.coveragePercent);
 let prior=0n,selectedSum=0n;
 if(r.items.some(x=>{
   const cum=moneyMinor(x.cumulativeAbsoluteAmount),amount=moneyMinor(x.absoluteAmount);
   if(cum<prior+amount||cum>total||amount<min||amount!==abs(moneyMinor(x.signedAmount)))return true;
   prior=cum;selectedSum+=amount;return false;
 })||new Set(r.items.map(x=>x.stableRowId)).size!==r.items.length||!r.items.length||r.selectedCount!==r.items.length||
 r.selectedCount>r.populationCount||r.populationCount>500||selectedSum!==selected||selected>total||pct<0n||pct>100000000n||abs(moneyMinor(r.populationSignedTotal))>total)
  throw new Error(p+': inconsistent deterministic account balance selection');
 const n=selected*100000000n,q=n/total,rem=n%total,rounded=q+(rem*2n>total||rem*2n===total&&q%2n===1n?1n:0n);
 if(pct!==rounded)throw new Error(p+': inconsistent exact absolute ratio');
 return r;
}

export const nativeScheduleName='TRIAL_BALANCE_ACCOUNT_BALANCES';
const status=oneOf('RECONCILED','APPROVED');
const row=obj({sourceRowId:guid,stableRowId:text(200),sourceLine:nat,accountCode:text(100),accountName:text(500),signedAmount:fixed,currency});
const ledger=obj({scheduleId:guid,status,canApprove:bool,rowCount:nat,datasetId:guid,sourceDecisionId:guid,currency,entity:text(200),sourceDigest:sha256});
const home=obj({nativeTbAccountSamplingOnly:trueOnly,engagementId:guid,currency,canPrepare:bool,canSample:bool,schedules:arr(ledger,100),
 procedures:arr(obj({procedureId:guid,title:text(500),code:text(100)}),100)});
export function readTbSchedule(v:unknown,p:string){
 const x=home(v,p);
 if(new Set(x.schedules.map(i=>i.scheduleId)).size!==x.schedules.length||new Set(x.procedures.map(i=>i.procedureId)).size!==x.procedures.length||
 x.schedules.some(r=>r.currency!==x.currency||r.rowCount===0||r.canApprove&&r.status!=='RECONCILED'))throw new Error(p+': mixed or unpinned schedule scope');
 return x;
}
const exactBasis=obj({scheduleId:nullable(guid),datasetId:guid,sourceDecisionId:guid,currency,entity:text(200),sourceDigest:sha256,rowCount:nat,
 signedTotal:fixed,absoluteTotal:positiveFixed,residual:fixed,rows:arr(row,500)});
export function verifyTbBasis(v:unknown,p:string){
 const x=exactBasis(v,p);
 let signed=0n,absolute=0n,prior=0;
 if(!x.rows.length||x.rows.length!==x.rowCount||
  new Set(x.rows.map(r=>r.sourceRowId)).size!==x.rows.length||new Set(x.rows.map(r=>r.stableRowId)).size!==x.rows.length||
  x.rows.some(r=>{
   if(r.currency!==x.currency||r.sourceLine<=prior)return true;
   prior=r.sourceLine;const m=moneyMinor(r.signedAmount);signed+=m;absolute+=abs(m);return false;
  })||signed!==moneyMinor(x.signedTotal)||absolute!==moneyMinor(x.absoluteTotal)||x.residual!=='0.000000'||x.signedTotal!=='0.000000')
  throw new Error(p+': supplied balance schedule does not match retained source row facts');
 return x;
}
export const scheduleAction=oneOf('PREPARE','APPROVE');
export const prepareFields=obj({rationale:text(4000)});
export const approveFields=obj({scheduleId:guid,conclusion:text(4000)});
export const schedulePreview=obj({requestId:guid,engagementId:guid,action:scheduleAction,expectedRevision:oneOf('0','1'),
 fields:(v:unknown)=>v,canProceed:trueOnly,reviewBasis:sha256,requestHash:sha256,basis:verifyTbBasis});
const sampleProof=obj({nativeTbAccountSamplingOnly:trueOnly,previewDigest:sha256,reviewBasis:sha256,sourceDigest:sha256,outcome:(v:unknown)=>v});
export function sampleInfo(value:unknown,path:string){
 const proof=sampleProof(value,path);
 if(proof.reviewBasis===proof.previewDigest)throw new Error(path+': review basis and request digest must be independent');
 return proof;
}
export const sampleAck=obj({nativeTbAccountSamplingOnly:trueOnly,previewDigest:sha256,selectionId:guid,
 selectedCount:nat,populationCount:nat,coveragePercent:fixed});
export const allActions=oneOf('PREPARE','APPROVE','SAMPLE');
export const retainedReceipt=obj({eventId:guid,scheduleId:guid,selectionId:nullable(guid),requestId:guid,engagementId:guid,
 action:allActions,status:oneOf('RECONCILED','APPROVED','SUBMITTED'),requestHash:sha256,reviewBasis:sha256});
export function scheduleLookup(v:unknown,p:string){
 const r=obj({found:bool,receipt:nullable(retainedReceipt)})(v,p);
 if(r.found!==!!r.receipt)throw new Error(p+': invalid actor-owned result');return r;
}
export type ScheduleRow=ReturnType<typeof ledger>;
export type ScheduleAction=ReturnType<typeof scheduleAction>;
export type ExactOutcome=ReturnType<typeof exactOutcome>;

const nil:Decoder<null>=(v,p)=>{if(v!==null)throw new Error(p+': unsupported test facts');return null;};
const disabled:Decoder<false>=(v,p)=>{if(v!==false)throw new Error(p+': unsupported test permission');return false;};
const generation:Decoder<string>=(v,p)=>{const s=str(19)(v,p);if(!/^(0|[1-9]\d{0,18})$/.test(s)||BigInt(s)>9223372036854775807n)throw new Error(p+': invalid input generation');return s;};

export const limitationAction=oneOf('RECORD','REVIEW');
export const limitationStatus=oneOf('RECORDED','REVIEWED','CHANGES_REQUIRED');
const emptyEvidence:Decoder<[]>=(v,p)=>{if(!Array.isArray(v)||v.length)throw new Error(p+': this limitation does not assert evidence');return [];};
export const recordLimitationFields=obj({workPerformed:text(4000),evidenceReferences:emptyEvidence,result:oneOf('LIMITATION'),
 exceptionAmount:nil,contradictoryEvidence:nil,followUp:text(4000)});
export const reviewLimitationFields=obj({decision:oneOf('REVIEWED','CHANGES_REQUIRED'),comment:nullable(text(4000))});
const retainedLimitation=obj({testId:guid,workPerformed:text(4000),followUp:text(4000),revision:oneOf('1'),status:limitationStatus,
 review:nullable(obj({id:guid,decision:oneOf('REVIEWED','CHANGES_REQUIRED'),comment:nullable(text(4000)),reviewedAt:instant}))});
const enabled=(v:unknown,p:string)=>v===undefined?false:bool(v,p);
const limitationSubset=obj({nativeTbItemLimitationOnly:enabled,canRecordLimitation:enabled,canReviewLimitation:enabled,limitation:nullable(retainedLimitation)});
export function readItemLimitation(v:unknown,p:string){
 const x=limitationSubset(v,p),r=x.limitation;
 if(!x.nativeTbItemLimitationOnly&&(x.canRecordLimitation||x.canReviewLimitation||r!==null)||
    x.canRecordLimitation&&r!==null||x.canReviewLimitation&&r?.status!=='RECORDED'||
    r&&(((r.status==='RECORDED')!==(r.review===null))||r.review&&(r.review.decision!==r.status||r.review.decision==='CHANGES_REQUIRED'&&!r.review.comment)))
   throw new Error(p+': inconsistent scoped limitation state');
 return x;
}

const sampleRowCore=obj({selectionItemId:guid,sourceRowId:guid,stableRowId:text(200),signedAmount:fixed,currency,inclusionReason:text(1000),
 testResult:nil,testRevision:nil,exceptionAmount:nil,cutOffTestId:nil,cutOffIndicator:nil,cutOffException:nil,cutOffRevision:nil,
 subsequentMatchId:nil,subsequentState:nil,matchedAmount:nil,subsequentRevision:nil,auditItemTestId:nil,testWorkPerformed:nil,evidenceReferences:nil,
 contradictoryEvidence:nil,followUp:nil,testReviewed:nil,testReviewDecision:nil,testReviewComment:nil,canReviewTest:disabled,canReview:disabled});
export const selectionDecision=oneOf('REVIEWED','CHANGES_REQUIRED');
export const selectionStatus=oneOf('SUBMITTED','REVIEWED','CHANGES_REQUIRED');
const sampleRow:Decoder<ReturnType<typeof sampleRowCore>&ReturnType<typeof readItemLimitation>>=(v,p)=>{
 const row=sampleRowCore(v,p);
 return {...row,...readItemLimitation(v,p)};
};
const selectionReview=obj({id:guid,decision:selectionDecision,comment:nullable(text(4000)),revision:oneOf('2'),reviewedAt:instant});
const set=obj({nativeTbAccountSamplingOnly:trueOnly,engagementId:guid,scheduleId:guid,sourceDigest:sha256,canReview:bool,selectionReview:nullable(selectionReview),
 selectionId:guid,procedureId:guid,method,rationale:text(4000),tolerableMisstatement:nullable(positiveFixed),status:selectionStatus,selectedCount:nat,selectedSignedTotal:fixed,
 inputGeneration:generation,testedCount:nil,exceptionCount:nil,cutOffRecordedCount:nil,subsequentMatchedCount:nil,items:arr(sampleRow,100),
 totalCount:nat,page:nat,pageSize:nat});
export function fullTbSampleSet(v:unknown,p:string,selectionId:string,scheduleId:string){
 const x=set(v,p);
 if(((x.status==='SUBMITTED')!==(x.selectionReview===null))||x.canReview&&x.status!=='SUBMITTED'||
   x.selectionReview&&(x.selectionReview.decision!==x.status||x.selectionReview.decision==='CHANGES_REQUIRED'&&!x.selectionReview.comment)||
   x.selectionId!==selectionId||x.scheduleId!==scheduleId||x.page!==1||x.pageSize!==100||x.totalCount!==x.selectedCount||x.items.length!==x.totalCount||
   !x.totalCount||new Set(x.items.map(r=>r.selectionItemId)).size!==x.totalCount||new Set(x.items.map(r=>r.sourceRowId)).size!==x.totalCount||
   new Set(x.items.map(r=>r.stableRowId)).size!==x.totalCount||x.items.some(r=>r.currency!==x.items[0]!.currency||r.signedAmount==='0.000000'||r.nativeTbItemLimitationOnly&&x.status!=='REVIEWED')||
   x.items.reduce((sum,r)=>sum+moneyMinor(r.signedAmount),0n)!==moneyMinor(x.selectedSignedTotal))
  throw new Error(p+': incomplete or mismatched retained account selection');
 return x;
}

export function scopedTbSampleSet(v:unknown,p:string,context:{engagementId:string;selectionId:string}){
 const {scheduleId}=obj({scheduleId:guid})(v,p);
 const result=fullTbSampleSet(v,p,context.selectionId,scheduleId);
 if(result.engagementId!==context.engagementId)throw new Error(p+': wrong engagement for retained sample');
 return result;
}
export const reviewPreview=obj({nativeTbAccountSamplingOnly:trueOnly,selectionId:guid,requestId:guid,decision:selectionDecision,
 comment:nullable(text(4000)),expectedRevision:oneOf('1'),reviewBasis:sha256,requestHash:sha256,canProceed:trueOnly,
 selectedCount:nat,selectedSignedTotal:fixed,sourceDigest:sha256});
export const reviewAck=obj({selectionId:guid,selectedCount:nat,selectedSignedTotal:fixed,status:selectionDecision});

const reviewReceipt=obj({nativeTbAccountSamplingOnly:trueOnly,id:guid,reviewerUserId:guid,selectionId:guid,engagementId:guid,requestId:guid,
 decision:selectionDecision,comment:nullable(text(4000)),revision:oneOf('2'),reviewedAt:instant,reviewBasis:sha256,requestHash:sha256,
 sourceDigest:sha256,selectedCount:nat,selectedSignedTotal:fixed,status:selectionDecision});
export function reviewReceiptLookup(v:unknown,p:string){
 const x=obj({found:bool,receipt:nullable(reviewReceipt)})(v,p);
 if(x.found!==!!x.receipt||x.receipt&&(x.receipt.status!==x.receipt.decision||x.receipt.decision==='CHANGES_REQUIRED'&&!x.receipt.comment||!x.receipt.selectedCount))
   throw new Error(p+': unsupported independent selection review receipt');
 return x;
}

const limitIntent={nativeTbItemLimitationOnly:trueOnly,engagementId:guid,selectionId:guid,selectionItemId:guid,
 sourceRowId:guid,signedAmount:fixed,sourceDigest:sha256,testId:nullable(guid),action:limitationAction,requestId:guid,
 fields:(v:unknown)=>v,reviewBasis:sha256,requestHash:sha256};
export const itemLimitationPreview=obj({...limitIntent,expectedRevision:oneOf('0','1'),canProceed:trueOnly});
export const itemLimitationAck=obj({auditItemTestId:guid,revision:oneOf('1'),result:oneOf('LIMITATION')});
const itemReceipt=obj({...limitIntent,id:guid,revision:oneOf('1','2'),actorUserId:guid,status:limitationStatus,result:oneOf('LIMITATION')});
export function itemLimitationLookup(v:unknown,p:string){
 const x=obj({found:bool,receipt:nullable(itemReceipt)})(v,p);
 if(x.found!==!!x.receipt||x.receipt&&(!x.receipt.testId||(x.receipt.action==='RECORD')!==(x.receipt.status==='RECORDED')))
    throw new Error(p+': invalid scoped limitation receipt');
 return x;
}
