import { Component,computed,inject,linkedSignal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr,date,guid,nat,nullable,obj,oneOf,sha256,str,type Decoder } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

const literal=<const T extends true|false|null>(x:T):Decoder<T>=>(v,p)=>{
  if(v!==x)throw new Error(p+': invalid external-period scope');
  return x;
};
const nonempty=(limit:number):Decoder<string>=>(v,p)=>{
  const s=str(limit)(v,p);if(!s.trim())throw new Error(p+': missing text');return s;
};
const isoDate:Decoder<string>=(v,p)=>{
  const s=date(v,p),t=new Date(s+'T00:00:00.000Z');
  if(Number.isNaN(t.getTime())||t.toISOString().slice(0,10)!==s)throw new Error(p+': invalid calendar day');
  return s;
};
const revision:Decoder<string>=(v,p)=>{
  const s=str(19)(v,p);
  if(!/^[1-9]\d{0,18}$/.test(s)||BigInt(s)>9223372036854775807n)throw new Error(p+': invalid period revision');
  return s;
};
const positive=literal(true),negative=literal(false);
const period=obj({id:guid,clientId:guid,clientName:nonempty(300),periodCode:nonempty(50),startDate:isoDate,endDate:isoDate,
  status:oneOf('DRAFT'),revision,priorPeriodCode:nullable(nonempty(50))});
const overview=obj({nativeExternalPeriodMaintenanceReadOnly:positive,restatementsAvailable:negative,restatements:literal(null),
  clients:arr(obj({id:guid,name:nonempty(300)}),250),periods:arr(period,500)});
export function decodeExternalPeriods(value:unknown,path:string){
  const x=overview(value,path),names=new Map(x.clients.map(c=>[c.id,c.name]));
  if(names.size!==x.clients.length||new Set(x.periods.map(p=>p.id)).size!==x.periods.length||
     x.periods.some(p=>names.get(p.clientId)!==p.clientName||p.endDate<p.startDate))
    throw new Error(path+': inconsistent reporting-period scope');
  return x;
}
const read=obj({
  nativeExternalPeriodMaintenanceReadOnly:positive,readinessAssessmentAvailable:negative,clientId:guid,periodId:guid,periodCode:nonempty(50),periodStatus:oneOf('DRAFT'),
  revision,canClose:negative,canDecideClose:negative,canReopen:negative,packageCount:nat,
  blockers:arr(obj({code:nonempty(150),detail:nonempty(2000)}),50),
});
export type ExternalPeriod=ReturnType<typeof period>;
export function decodeExternalReadiness(value:unknown,path:string,expected:ExternalPeriod){
  const x=read(value,path);
  if(x.clientId!==expected.clientId||x.periodId!==expected.id||x.periodCode!==expected.periodCode||
     x.revision!==expected.revision||x.periodStatus!==expected.status||new Set(x.blockers.map(b=>b.code)).size!==x.blockers.length)
    throw new Error(path+': refresh the overview before viewing a changed period');
  return x;
}

export const closedPeriodRequired='A closed reporting period is required.';
const rollForwardState=obj({
 nativeExternalPeriodMaintenanceReadOnly:positive,readinessAssessmentAvailable:negative,clientId:guid,periodId:guid,
 action:oneOf('ROLL_FORWARD'),restatementId:literal(null),reviewBasis:sha256,canProceed:negative,
 blockers:arr(oneOf(closedPeriodRequired),1),periodStatus:oneOf('DRAFT'),revision,
 packages:arr(obj({id:guid,calculationHash:sha256,currency:(v,p)=>{const c=str(3)(v,p);if(!/^[A-Z]{3}$/.test(c))throw new Error(p+': invalid currency');return c;}}),250),
});
export function decodeBlockedRollForward(value:unknown,path:string,expected:ExternalPeriod){
 const x=rollForwardState(value,path);
 if(x.clientId!==expected.clientId||x.periodId!==expected.id||x.periodStatus!==expected.status||
   x.revision!==expected.revision||x.blockers.length!==1||new Set(x.packages.map(p=>p.id)).size!==x.packages.length)
   throw new Error(path+': roll-forward state did not match the selected draft period');
 return x;
}

@Component({
 imports:[MatButtonModule,RouterLink,...SHARED],
 template:`
 <audit-page-header title="External reporting periods" description="Read-only reporting-period records. Open a period to activate it, close it or reopen it." />
 <button matButton type="button" [disabled]="overview.loading()" (click)="refresh()">Refresh external periods</button>
 <audit-state [loading]="overview.loading()" [error]="overview.error()" label="authorized external reporting periods" />
 @if (overview.data();as o) {
   <section class="panel" aria-label="Authorized external reporting periods">
     <h2>Draft periods</h2>
     <p>{{o.clients.length}} authorized {{o.clients.length===1?'client':'clients'}} · {{o.periods.length}} periods shown</p>
     <p>This view does not perform roll-forward or restatement actions.</p>
     @for(p of o.periods;track p.id){
       <article [attr.data-period-id]="p.id" [attr.data-client-id]="p.clientId">
         <h3>{{p.periodCode}} · {{p.clientName}}</h3><p>{{p.startDate}} to {{p.endDate}} · DRAFT · revision {{p.revision}}</p>
         @if(p.priorPeriodCode){<p>Prior period: {{p.priorPeriodCode}}</p>}
         <a matButton [routerLink]="['/app/accounting/periods',p.id]">Open {{p.periodCode}}</a>
         <button matButton type="button" (click)="select(p.id)" [attr.aria-pressed]="selected()?.id===p.id">View recorded readiness for {{p.periodCode}}</button>
       </article>
     } @empty { <p>No supported draft reporting periods are visible in your current assignment.</p> }
   </section>
 }
 @if (selected();as p) {
    <section class="panel" aria-label="Recorded partial period readiness">
      <h2>Recorded readiness for {{p.periodCode}}</h2>
      <p>Partial checks only. This is not a close-readiness determination. A Partner closes and reopens a period on its own page.</p>
      <audit-state [loading]="readiness.loading()" [error]="readiness.error()" label="exact period revision" />
      @if(readiness.data();as r){
        <p>{{r.packageCount}} recorded {{r.packageCount===1?'package':'packages'}} · revision {{r.revision}}</p>
        @for(b of r.blockers;track b.code) { <p>{{b.detail}}</p> }
        <button matButton type="button" (click)="inspectRollForward()" [disabled]="rollForward.loading()">Inspect roll-forward blocker</button>
      }
    </section>
    @if (rollForwardSelection()) {
      <section class="panel" aria-label="Blocked roll-forward state">
        <h2>Roll-forward status for {{p.periodCode}}</h2>
        <p>Read-only. This does not assess closing readiness or create a successor period.</p>
        <audit-state [loading]="rollForward.loading()" [error]="rollForward.error()" label="the selected draft period's roll-forward blocker" />
        @if (rollForward.data();as state) {
          <p>{{state.blockers[0]}}</p>
          <p>DRAFT · revision {{state.revision}} · authorization to proceed: not available.</p>
          <p>Review basis SHA-256 <code>{{state.reviewBasis}}</code></p>
          <h3>Recorded package references in this scope</h3>
          <ul>@for(pack of state.packages;track pack.id){
            <li>Package <code>{{pack.id}}</code> · {{pack.currency}} · calculation SHA-256 <code>{{pack.calculationHash}}</code></li>
          }@empty { <li>No package references were returned for this selected scope.</li> }</ul>
        }
      </section>
    }
 }`,
})
export class ExternalPeriodMaintenance {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 private readonly scope=computed(()=>{
   const a=this.session.current();
   return a?.staff?JSON.stringify([a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 readonly overview=this.api.resource(()=>this.scope()?'/api/ui/accounting/external-period-maintenance':null,decodeExternalPeriods);
 private readonly chosen=linkedSignal({source:this.scope,computation:():string|null=>null});
 readonly selected=computed(()=>{
   const id=this.chosen();
   return id&&this.scope()&&!this.overview.loading()?this.overview.data()?.periods.find(p=>p.id===id)??null:null;
 });
 readonly readiness=this.api.resource(()=>{
   const p=this.selected();
   return p?`/api/ui/accounting/clients/${p.clientId}/periods/${p.id}/readiness`:null;
 },(value,path)=>{
   const expected=this.selected();
   if(!expected)throw new Error('Period selection changed');
   return decodeExternalReadiness(value,path,expected);
 });
 private readonly currentReadiness=computed(()=>{
   const p=this.selected(),r=this.readiness.data();
   return p&&r&&!this.readiness.loading()&&r.periodId===p.id&&r.clientId===p.clientId&&r.revision===p.revision?p:null;
 });
 readonly rollForwardSelection=linkedSignal({source:this.currentReadiness,computation:():ExternalPeriod|null=>null});
 readonly rollForward=this.api.resource(()=>{
   const p=this.rollForwardSelection();
   return p&&p===this.currentReadiness()?'/api/ui/accounting/period-maintenance/clients/'+p.clientId+'/state?'+
     new URLSearchParams({action:'ROLL_FORWARD',periodId:p.id}):null;
 },(value,path)=>{
   const p=this.rollForwardSelection();
   if(!p||p!==this.currentReadiness())throw new Error('Draft period selection changed');
   return decodeBlockedRollForward(value,path,p);
 });
 inspectRollForward(){
   const p=this.currentReadiness();
   if(!p||this.rollForward.loading())return;
   if(this.rollForwardSelection()===p)this.rollForward.reload();else this.rollForwardSelection.set(p);
 }
 refresh(){this.rollForwardSelection.set(null);this.chosen.set(null);this.overview.reload();}
 select(id:string){
   if(!this.scope()||this.overview.loading()||!this.overview.data()?.periods.some(p=>p.id===id))return;
   this.rollForwardSelection.set(null);
   if(this.chosen()===id)this.readiness.reload();
   else this.chosen.set(id);
 }
}
