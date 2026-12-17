import { Component,inject,signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api,routeGuid } from '../../core/api';
import { SHARED } from '../../core/ui';
import { obj } from '../../core/decode';
import { decodeReviewPoint } from './records';
import { reviewPointStatus } from './review-point-command-contracts';
import { ReviewPointCommandState } from './review-point-command-state';
import { ReviewPointCommandReview } from './review-point-command-review';
import { nativeReviewPointMarker } from './native-supplemental-review-point-contracts';

@Component({
  imports:[RouterLink,MatButtonModule,ReviewPointCommandReview,...SHARED],
  template:`<a [routerLink]="['/app/engagements',engagementId(),'fieldwork','supplemental-workpapers',workpaperId(),'review-points']">Back to workpaper review points</a>
    <audit-page-header title="Supplemental workpaper review point"
      description="Administrative clear or reopen only. No file approval, change to retained evidence, or audit conclusion is recorded here." />
    <button matButton type="button" (click)="detail.reload()" [disabled]="flow.busy()">Refresh exact review point</button>
    <audit-state [loading]="detail.loading()" [error]="detail.error()" label="current supplemental workpaper review point" />
    @if(detail.data();as point){
      <section class="panel" aria-label="Exact administrative point">
        <h2>Review point <code>{{point.id}}</code></h2><p>{{point.comment}}</p>
        <p>Workpaper <code>{{point.targetId}}</code> · immutable target revision {{point.targetRevision}}</p>
        <p>{{point.cleared?'Cleared':point.significant?'Open, marked significant':'Open'}} · disposition revision {{point.dispositionRevision}}</p>
        @if(point.canChangeDisposition){
          <label>Reviewed submission route
            <select aria-label="Reviewed submission route" [disabled]="flow.busy()||flow.uncertain()" #modeSelect
              [value]="mode()" (change)="select(modeSelect.value)">
              <option value="COMMAND">Reviewed command</option>
              <option value="DIRECT">Direct disposition with the same review proof</option>
            </select>
          </label>
          @if(point.cleared){
            <button matButton type="button" [disabled]="!flow.canPrepare('REOPEN')" (click)="flow.prepare(reopen)">Preview reopening administrative point</button>
          }@else{
            <button matButton type="button" [disabled]="!flow.canPrepare('CLEAR')" (click)="flow.prepare(clear)">Preview clearing administrative point</button>
          }
        }
      </section>
    }
    @if(detail.data()||flow.receipt()&&detail.loading()){
      <audit-review-point-command-review [flow]="flow" />
    }`,
})
export class NativeSupplementalReviewPointDetail {
  private readonly api=inject(Api);
  readonly id=routeGuid('pointId');
  readonly workpaperId=routeGuid();
  readonly engagementId=routeGuid('engagementId');
  readonly mode=signal<'COMMAND'|'DIRECT'>('COMMAND');
  readonly detail=this.api.resource(()=>this.id()&&this.workpaperId()&&this.engagementId()?'/api/ui/reviews/'+this.id():null,(raw,path)=>{
    obj({nativeSupplementalReviewPointsOnly:nativeReviewPointMarker})(raw,path);
    const point=decodeReviewPoint(raw,path);
    if(point.id!==this.id()||point.engagementId!==this.engagementId()||point.targetId!==this.workpaperId()||
      point.targetKind!=='workpaper'||point.targetRevision!=='1'||point.dispositionRevision==='0'||
      point.status!==reviewPointStatus(point.cleared,point.significant))throw new Error('Wrong exact review point target');
    return point;
  });
  readonly flow=new ReviewPointCommandState(()=>this.id(),()=>this.detail.data(),
    ()=>!!this.detail.data()?.canChangeDisposition&&!this.detail.loading()&&!this.detail.error(),()=>this.detail.reload(),
    ()=>{}, {nativeOnly:true,direct:()=>this.mode()==='DIRECT'});
  readonly clear=()=>({action:'CLEAR'});
  readonly reopen=()=>({action:'REOPEN'});
  select(mode:string){
    if(this.flow.busy()||this.flow.uncertain()||(mode!=='COMMAND'&&mode!=='DIRECT'))return;
    this.mode.set(mode);this.flow.inputChanged();
  }
}
