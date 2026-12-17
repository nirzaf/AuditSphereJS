import { HttpClient } from '@angular/common/http';
import { Component,computed,effect,inject,input,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { firstValueFrom,timeout } from 'rxjs';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { decodeNativeStatementDrilldown,nativeContributionCsvHeader } from './native-statement-export-contracts';
import type { StatementPage } from './statement-contracts';

const maxCsvBytes=8*1024*1024;
const digestHex=async(bytes:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  n=>n.toString(16).padStart(2,'0')).join('');
function attachmentIdentity(value:string){
  if(!/^attachment(?:;|$)/i.test(value))return null;
  const extended=/filename\*=UTF-8''([^;]+)/i.exec(value)?.[1];
  if(extended)try{return decodeURIComponent(extended);}catch{return null;}
  return /filename="?([^";]+)"?/i.exec(value)?.[1]?.trim()??null;
}
@Component({
  selector:'audit-native-statement-export',
  imports:[MatButtonModule,...SHARED],
  template:`@if(canExport()||canDrilldown()){
    <section class="panel" aria-label="Exact mapped statement exports and drill-down">
      <h3>Exact unadjusted statement basis</h3>
      <p>The full read and CSV contain reviewed mapped balances and underlying account contributions only. No comparatives, professional evidence, or issued financial statements are included.</p>
      @if(canDrilldown()){
        <button matButton type="button" [disabled]="drilldown.loading()||busy()" (click)="inspect()">
          {{opened()?'Hide full mapped statement drill-down':'Open full mapped statement drill-down'}}
        </button>
      }
      @if(opened()){
        <audit-state [loading]="drilldown.loading()" [error]="drilldown.error()" label="exact mapped statement drill-down" />
        @if(drilldown.data();as d){
          <section aria-label="Full native mapped statement drill-down">
            <p>{{d.currency}} · mapping version {{d.mappingVersion}} · {{d.balances?'Mapped balances reconcile':'Mapped balance reconciliation differs'}}</p>
            @for(s of [d.profitOrLoss,d.financialPosition];track s.title){
              <h4>{{s.title}}</h4><p>{{s.totalLabel}}: {{s.total}}</p>
              <div class="table-scroll"><table>
                <caption>{{s.title}} · full native mapping</caption>
                <thead><tr><th scope="col">Line</th><th scope="col">Section</th><th scope="col">Amount</th><th scope="col">Source accounts</th></tr></thead>
                <tbody>@for(l of s.lines;track l.statementSection+':'+l.destinationCode){
                  <tr><th scope="row">{{l.destinationCode}}</th><td>{{l.statementSection}}</td><td>{{l.amount}}</td>
                    <td>{{l.sourceAccounts.join(', ')}}</td></tr>
                }@empty{<tr><td colspan="4">No lines in this section of the exact mapping.</td></tr>}</tbody>
              </table></div>
            }
          </section>
        }
      }
      @if(canExport()){
        <p>The CSV contains both sections and every source contribution, regardless of the active screen filter.</p>
        <label><input type="checkbox" #reviewed [checked]="checked()" [disabled]="busy()" (change)="checked.set(reviewed.checked)" />
          I reviewed the current unadjusted mapping and want its full contribution CSV.</label>
        <button matButton type="button" [disabled]="!checked()||busy()" (click)="exportCsv()">Export full mapped statement CSV</button>
      }
      <p aria-live="polite">{{notice()}}</p>
    </section>
  }`,
})
export class NativeStatementExport {
  readonly basis=input.required<StatementPage['basis']>();
  readonly canDrilldown=input(false);
  readonly canExport=input(false);
  private readonly http=inject(HttpClient);
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  readonly opened=signal(false);
  readonly checked=signal(false);
  readonly busy=signal(false);
  readonly notice=signal('');
  private readonly scope=computed(()=>{
    const a=this.session.current(),b=this.basis();
    return a?.staff&&b.reviewerId&&b.reviewedAt?[a.userId,a.firmId,a.generation,this.session.invalidation(),
      b.engagementId,b.clientId,b.mappingId,b.datasetId,b.datasetDigest,b.revision].join('/'):null;
  });
  private readonly base=computed(()=>'/api/ui/engagements/'+this.basis().engagementId+'/statements');
  readonly drilldown=this.api.resource(()=>this.canDrilldown()&&this.opened()&&this.scope()?this.base():null,(raw,path)=>{
    const d=decodeNativeStatementDrilldown(raw,path), b=this.basis();
    if(d.engagementId!==b.engagementId||d.mappingVersionId!==b.mappingId||d.mappingVersion!==b.mappingVersion||
      d.datasetDigest!==b.datasetDigest||d.basisRevision!==b.revision||d.currency!==b.currency)throw new Error('Current mapped basis differs');
    return d;
  });
  private epoch=0;
  constructor(){
    effect(()=>{
      this.scope();this.canDrilldown();this.canExport();
      untracked(()=>{this.epoch++;this.opened.set(false);this.checked.set(false);this.busy.set(false);this.notice.set('');});
    });
  }
  inspect(){if(this.canDrilldown()&&this.scope()&&!this.busy())this.opened.update(x=>!x);}
  async exportCsv(){
    const scope=this.scope(),b=this.basis(),generation=this.epoch;
    if(!scope||!this.canExport()||!this.checked()||this.busy())return;
    const current=()=>this.epoch===generation&&this.scope()===scope&&this.canExport();
    this.checked.set(false);this.busy.set(true);this.notice.set('');
    try{
      const response=await firstValueFrom(this.http.post(this.base()+'/export',{revision:b.revision,mappingId:b.mappingId},
        {observe:'response',responseType:'blob'}).pipe(timeout(60000)));
      if(!current())return;
      const file=response.body,headers=response.headers,h=headers.get('x-content-sha256');
      const name='auditsphere-statements-'+b.engagementId+'-'+b.mappingId+'.csv';
      if(!file||file.size<=0||file.size>maxCsvBytes||!h||!/^[a-f0-9]{64}$/.test(h)||
        headers.get('content-type')?.split(';')[0]!=='text/csv'||headers.get('x-statement-basis')!==b.revision||
        headers.get('x-mapping-id')!==b.mappingId||headers.get('x-engagement-id')!==b.engagementId||
        attachmentIdentity(headers.get('content-disposition')??'')!==name)throw new Error();
      const bytes=await file.arrayBuffer(),digest=await digestHex(bytes);
      if(!current())return;
      const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      if(digest!==h||!text.startsWith(nativeContributionCsvHeader+'\r\n'))throw new Error();
      const url=URL.createObjectURL(new Blob([bytes],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');
      a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      this.notice.set('Saved the full unadjusted CSV and verified its digest on the exact current mapping. No package was issued.');
    }catch{if(current())this.notice.set('No CSV was saved. Refresh the exact mapped basis and review it again before requesting export.');}
    finally{if(current())this.busy.set(false);}
  }
}
