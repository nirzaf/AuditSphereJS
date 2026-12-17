import { Component,computed,effect,inject,input,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { NativeDifferenceAreaSummary } from './native-difference-area-summary';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { arr,bool,guid,nat,nullable,obj,oneOf,sha256,str } from '../../core/decode';
import { currency,exactF6,nonblank,yes } from './native-uncorrected-differences-contracts';

function totalF6(v:unknown,p:string){
 const amount=str(24)(v,p);
 if(!/^-?(?:0|[1-9]\d{0,15})\.\d{6}$/.test(amount)||amount==='-0.000000')throw new Error(p+': invalid aggregate amount');
 return amount;
}
const populationRow=obj({differenceId:guid,evaluationId:guid,accountArea:nonblank(80),differenceType:nonblank(80),amount:exactF6,currency});
const basis=obj({rowCount:nat,currency,grossUncorrected:totalF6,netUncorrected:totalF6,
 materialityAssessmentId:guid,ratificationId:guid,populationHash:sha256});
const entry=obj({assessmentId:guid,status:oneOf('SUBMITTED','REVIEWED'),revision:oneOf('1','2'),conclusion:nonblank(4000),basis,current:bool,canReview:bool});
const list=obj({nativeUncorrectedAggregateOnly:yes,engagementId:guid,canAggregate:bool,nativeAuditDifferencesAreaAvailable:(v:unknown)=>v===true,items:arr(entry,100)});
const preview=obj({action:oneOf('PREPARE','REVIEW'),conclusion:nonblank(4000),engagementId:guid,requestId:guid,requestHash:sha256,reviewBasis:sha256,expectedRevision:oneOf('0','1'),
 assessmentId:nullable(guid),basis,population:arr(populationRow,500),canProceed:yes,blockers:arr(str(500),10)});
const receipt=obj({action:oneOf('PREPARE','REVIEW'),conclusion:nonblank(4000),engagementId:guid,assessmentId:guid,requestId:guid,requestHash:sha256,reviewBasis:sha256,basis,
 status:oneOf('SUBMITTED','REVIEWED'),revision:oneOf('1','2')});
const lookup=obj({found:bool,receipt:nullable(receipt)});
const pending=obj({requestId:guid,requestHash:sha256,reviewBasis:sha256,populationHash:sha256,assessmentId:nullable(guid),revision:oneOf('1','2')});
type Entry=ReturnType<typeof entry>;
type Basis=ReturnType<typeof basis>;
type Pending=ReturnType<typeof pending>;
type Preview=ReturnType<typeof preview>&{conclusion:string};
type Receipt=ReturnType<typeof receipt>;
function minor(x:string){return BigInt(x.replace('.',''));}
function assertBasis(x:Basis,p:string){
 const net=minor(x.netUncorrected),gross=minor(x.grossUncorrected);
 if(x.rowCount<1||x.rowCount>500||gross<=0n||gross<(net<0n?-net:net))throw new Error(p+': inconsistent uncorrected aggregate');
 return x;
}
export function assertPopulation(rows:ReturnType<typeof populationRow>[],b:Basis){
 let net=0n,gross=0n;
 for(const row of rows){
   const amount=minor(row.amount);
   if(amount===0n||row.currency!==b.currency)throw new Error('Invalid difference in aggregate');
   net+=amount;gross+=amount<0n?-amount:amount;
 }
 if(new Set(rows.map(r=>r.differenceId)).size!==rows.length||new Set(rows.map(r=>r.evaluationId)).size!==rows.length||
   rows.length!==b.rowCount||gross!==minor(b.grossUncorrected)||net!==minor(b.netUncorrected))throw new Error('Aggregate population does not match');
}
export function decodeAggregateWorkspace(v:unknown,p:string){
 const r=list(v,p);
 if(new Set(r.items.map(i=>i.assessmentId)).size!==r.items.length||
   r.items.some(i=>(i.status==='REVIEWED')!==(i.revision==='2')||i.canReview&&(!i.current||i.status!=='SUBMITTED')))throw new Error(p+': stale aggregate lineage');
 for(const i of r.items)assertBasis(i.basis,p);
 return r;
}

@Component({
 selector:'audit-native-uncorrected-aggregate',
 imports:[MatButtonModule,NativeDifferenceAreaSummary,...SHARED],
 template:`
 <section class="panel" aria-label="Aggregate uncorrected differences">
   <h2>Aggregate uncorrected differences</h2>
   <p>Only the full retained population in this supported uncorrected cohort is evaluated. The amounts are declared, not verified ledger balances. No immateriality or audit clearance is inferred.</p>
   <button matButton type="button" (click)="view.reload()" [disabled]="busy()">Refresh aggregate assessments</button>
   <audit-state [loading]="view.loading()" [error]="view.error()" label="current scoped aggregate assessments" />
   @if(view.data();as w){
     @if(w.nativeAuditDifferencesAreaAvailable && reviewedAssessments().length){
       <button matButton type="button" [disabled]="areaOpen()||view.loading()" (click)="areaOpen.set(true)">View reviewed audit differences area</button>
       @if(areaOpen()){
         <audit-native-difference-area-summary [engagementId]="engagementId()" [reviewedAssessmentIds]="reviewedAssessments()" />
       }
     }
     @if(w.canAggregate&&!waiting()){
       <label>Aggregate conclusion<textarea aria-label="Aggregate conclusion" #note maxlength="4000" [value]="conclusion()" [disabled]="busy()" (input)="conclusion.set(note.value);reset()"></textarea></label>
       <button matButton type="button" (click)="prepare()" [disabled]="!ready()||busy()||!conclusion().trim()">Preview full uncorrected aggregate</button>
     }
     @for(item of w.items;track item.assessmentId){
       <article [attr.data-assessment-id]="item.assessmentId"><h3>{{item.current?'':'Historical only: '}}{{item.status}} · revision {{item.revision}}</h3>
         <p>{{item.conclusion}}</p><p>{{item.basis.rowCount}} declared records · gross {{item.basis.grossUncorrected}} · net {{item.basis.netUncorrected}} {{item.basis.currency}}</p>
         @if(item.canReview&&!waiting()){
           <button matButton type="button" (click)="prepare(item)" [disabled]="!ready()||busy()">Preview independent aggregate review</button>
         }
       </article>
     }@empty{<p>No scoped aggregate assessment has been recorded.</p>}
   }
   @if(proof();as p){
     <div aria-label="Review exact aggregate population" class="panel">
       <h3>{{p.assessmentId?'Review aggregate assessment':'Review exact uncorrected population'}}</h3>
       <p>{{p.conclusion}}</p><p>{{p.basis.rowCount}} declared records · gross {{p.basis.grossUncorrected}} · net {{p.basis.netUncorrected}} {{p.basis.currency}}</p>
       <p>Materiality <code>{{p.basis.materialityAssessmentId}}</code> · ratification <code>{{p.basis.ratificationId}}</code>.</p>
       <ol aria-label="Evaluated differences in this exact assessment">
         @for(entry of p.population;track entry.differenceId){
           <li>{{entry.accountArea}} · {{entry.differenceType}} · {{entry.amount}} {{entry.currency}}
             <small>Difference {{entry.differenceId}} · evaluation {{entry.evaluationId}}</small></li>
         }
       </ol>
       <p>Population SHA-256 <code>{{p.basis.populationHash}}</code></p>
       <label><input type="checkbox" #ok [checked]="reviewed()" (change)="reviewed.set(ok.checked)" /> I reviewed this exact population and conclusion.</label>
       <button matButton type="button" (click)="execute()" [disabled]="busy()||!reviewed()">{{p.assessmentId?'Record independent aggregate review':'Record reviewed aggregate'}}</button>
     </div>
   }
   @if(waiting()){
     <button matButton type="button" (click)="recover()" [disabled]="busy()">Check original aggregate receipt</button>
   }
   <p role="status">{{notice()}}</p>
 </section>`,
})
export class NativeUncorrectedAggregate {
 readonly engagementId=input.required<string>();
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 private readonly scope=computed(()=>{
  const a=this.session.current();return this.engagementId()&&a?.staff?JSON.stringify([this.engagementId(),a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 private readonly base=computed(()=>'/api/ui/engagements/'+this.engagementId()+'/native-audit-differences/aggregate');
 readonly view=this.api.resource(()=>this.scope()?this.base():null,(v,p)=>{
  const x=decodeAggregateWorkspace(v,p);if(x.engagementId!==this.engagementId())throw new Error('Wrong aggregate engagement');return x;
 });
 readonly areaOpen=signal(false);
 readonly reviewedAssessments=computed(()=>this.view.data()?.items.filter(r=>r.current&&r.status==='REVIEWED').map(r=>r.assessmentId)??[]);
 readonly conclusion=signal('');readonly busy=signal(false);readonly ready=signal(false);readonly reviewed=signal(false);
 readonly waiting=signal<Pending|null>(null);readonly proof=signal<Preview|null>(null);readonly notice=signal('');
 private key:string|null=null;
 constructor(){
  effect(()=>{const s=this.scope();untracked(()=>{this.ready.set(false);this.areaOpen.set(false);this.busy.set(false);this.waiting.set(null);this.notice.set('');
    this.reset();this.key=null;this.conclusion.set('');if(s)void this.restore(s);
  });});
  effect(()=>{this.view.data();untracked(()=>this.reset());});
 }
 reset(){this.proof.set(null);this.reviewed.set(false);}
 private async restore(s:string){
  try{
   const h=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
   const key='uncorrected-aggregate:'+Array.from(new Uint8Array(h),x=>x.toString(16).padStart(2,'0')).join('');
   if(this.scope()!==s)return;
   const saved=sessionStorage.getItem(key);
   if(saved){if(saved.length>650)throw new Error();this.waiting.set(pending(JSON.parse(saved),'original aggregate reference'));}
   this.key=key;this.ready.set(true);
  }catch{if(this.scope()===s)this.notice.set('Receipt storage unavailable. No action was submitted.');}
 }
 async prepare(item?:Entry){
  const scope=this.scope(),workspace=this.view.data(),text=item?.conclusion??this.conclusion().trim();
  const assessmentId=item?.assessmentId??null,expectedRevision=item?'1':'0',requestId=crypto.randomUUID();
  if(!scope||!workspace||!this.ready()||this.busy()||this.waiting()||!text||
    (item?!workspace.items.includes(item)||!item.canReview||item.revision!=='1':!workspace.canAggregate))return;
  this.reset();this.busy.set(true);this.notice.set('');
  try{
   const result=await this.api.command(this.base()+(assessmentId?'/'+assessmentId+'/review':'')+'/preview',
    {requestId,expectedRevision,...(!assessmentId&&{conclusion:text})});
   if(this.scope()!==scope||this.view.data()!==workspace||!item&&this.conclusion().trim()!==text)return;
   if(!result.ok)throw new Error();
   const p=preview(result.value,'exact aggregate preview');
   if(p.requestId!==requestId||p.engagementId!==this.engagementId()||p.expectedRevision!==expectedRevision||
     p.assessmentId!==assessmentId||p.action!==(assessmentId?'REVIEW':'PREPARE')||p.conclusion!==text||p.blockers.length||item&&JSON.stringify(p.basis)!==JSON.stringify(item.basis))throw new Error();
   assertPopulation(p.population,p.basis);
   this.proof.set({...p,conclusion:text,basis:assertBasis(p.basis,'aggregate preview')});
  }catch{if(this.scope()===scope)this.notice.set('Could not verify the full population preview. Nothing was submitted.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 private async reconcile(ref:Pending,s:string,ack?:string|true){
  const result=await this.api.get(this.base()+'/receipts/'+ref.requestId+'?requestHash='+ref.requestHash,lookup);
  if(this.scope()!==s)return;
  const r:Receipt|null=result.receipt;
  if(!result.found||!r||!this.key||r.engagementId!==this.engagementId()||r.requestId!==ref.requestId||r.requestHash!==ref.requestHash||
    r.reviewBasis!==ref.reviewBasis||r.action!==(ref.revision==='2'?'REVIEW':'PREPARE')||r.revision!==ref.revision||r.basis.populationHash!==ref.populationHash||
    (ref.revision==='2'?r.status!=='REVIEWED'||r.assessmentId!==ref.assessmentId:r.status!=='SUBMITTED')||
    (ack!==undefined&&ack!==(ref.revision==='2'?true:r.assessmentId)))throw new Error();
  assertBasis(r.basis,'retained aggregate receipt');sessionStorage.removeItem(this.key);this.waiting.set(null);this.conclusion.set('');
  this.notice.set('Verified the original '+(r.status==='REVIEWED'?'aggregate review':'aggregate assessment')+' receipt.');this.view.reload();
 }
 async execute(){
  const p=this.proof(),s=this.scope(),key=this.key;
  if(!p||!s||!key||!this.ready()||this.waiting()||this.busy()||!this.reviewed())return;
  const ref:Pending={requestId:p.requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis,assessmentId:p.assessmentId,
     populationHash:p.basis.populationHash,revision:p.assessmentId?'2':'1'};
  try{sessionStorage.setItem(key,JSON.stringify(ref));}catch{this.notice.set('Could not retain a receipt reference. Nothing was submitted.');return;}
  this.waiting.set(ref);this.reset();this.busy.set(true);
  try{
   const result=await this.api.command(p.assessmentId?'/api/ui/area-assessments/'+p.assessmentId+'/review':
    '/api/ui/engagements/'+this.engagementId()+'/fieldwork/aggregate',{requestId:p.requestId,expectedRevision:p.expectedRevision,
     reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true,...(!p.assessmentId&&{conclusion:p.conclusion})});
   if(this.scope()!==s)return;
   if(!result.ok||p.assessmentId&&result.value!==true)throw new Error();
   const ack=p.assessmentId?true:obj({auditAreaAssessmentId:guid,status:oneOf('SUBMITTED')})(result.value,'aggregate acknowledgement').auditAreaAssessmentId;
   await this.reconcile(ref,s,ack);
  }catch{if(this.scope()===s)this.notice.set('Outcome unconfirmed. Check the original receipt without resending.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 async recover(){
  const ref=this.waiting(),s=this.scope();if(!ref||!s||this.busy())return;
  this.busy.set(true);
  try{await this.reconcile(ref,s);}
  catch{if(this.scope()===s)this.notice.set('No exact actor-owned aggregate receipt verified. Do not resend.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
}
