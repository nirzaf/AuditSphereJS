import { Component,computed,inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { delegatedDetail } from './pbc-summary-delegation-contracts';
@Component({
 imports:[RouterLink,...SHARED],
 template:`
 <a routerLink="/portal">Back to client portal</a>
 <audit-page-header title="Delegated request summary" description="This view shows only the approved summary, request identifier and due date. It does not open the full request." />
 <audit-state [loading]="view.loading()" [error]="view.error()" label="currently delegated summary" />
 @if(view.data();as s){
   <section class="panel" aria-label="Approved delegated summary"><h2>Approved summary</h2><p>{{s.summary}}</p>
     <p>Request <code>{{s.id}}</code> · due date <time [dateTime]="s.dueDate">{{s.dueDate}}</time></p>
   </section>
 }`,
})
export class DelegatedPbcSummary {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 readonly id=routeGuid();
 private readonly allow=computed(()=>{const s=this.session.current();return !!this.id()&&s?.staff===false&&s.nativePortalAccount;});
 readonly view=this.api.resource(()=>this.allow()?'/api/ui/portal/requests/'+this.id():null,(v,p)=>{
   const x=delegatedDetail(v,p);if(x.id!==this.id())throw new Error('Wrong delegated request');return x;
 });
}
