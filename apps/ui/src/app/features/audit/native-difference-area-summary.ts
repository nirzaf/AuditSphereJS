import { Component,computed,inject,input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { arr,bool,guid,obj,oneOf,type Decoder } from '../../core/decode';
import { code,currency,exactF6,nonblank,yes } from './native-uncorrected-differences-contracts';
const nil:Decoder<null>=(v,p)=>{if(v!==null)throw new Error(p+': unsupported area evidence must be unavailable');return null;};
const section:Decoder<19>=(v,p)=>{if(v!==19)throw new Error(p+': wrong audit area section');return 19;};
const assessment=obj({assessmentId:guid,assessmentKind:oneOf('AGGREGATE_DIFFERENCES'),conclusion:nonblank(4000),status:oneOf('REVIEWED'),
 bookedAmount:nil,auditedAmount:nil,residualAmount:nil,currency:nil,revision:oneOf('2'),preparedByMe:bool});
const difference=obj({differenceId:guid,differenceType:code,amount:exactF6,currency,status:oneOf('EVALUATED'),correctionState:nil});
const dto=obj({nativeAuditDifferencesAreaOnly:yes,engagementId:guid,areaCode:oneOf('AUDIT_DIFFERENCES'),
 sectionNumber:section,sectionTitle:oneOf('Audit Differences & Adjustments'),
 assessments:arr(assessment,100),differences:arr(difference,500),
 procedureCount:nil,applicableProcedureCount:nil,reviewedProcedureCount:nil,procedures:nil,scheduleCount:nil,approvedScheduleCount:nil,
 selectionCount:nil,selectedItemCount:nil,testedItemCount:nil,exceptionItemCount:nil,cutOffRecordedCount:nil,cutOffExceptionCount:nil,
 subsequentRecordedCount:nil,subsequentMatchedCount:nil,confirmationCount:nil,confirmationClosedCount:nil,workpapersReviewed:nil,hasBlockingEvidence:nil});
export function decodeNativeDifferenceArea(v:unknown,p:string,engagementId:string,currentReviewedAssessmentIds:readonly string[]){
 const x=dto(v,p);
 if(x.engagementId!==engagementId||!x.assessments.length||x.assessments.length!==currentReviewedAssessmentIds.length||
   new Set(x.assessments.map(r=>r.assessmentId)).size!==x.assessments.length||
   new Set(currentReviewedAssessmentIds).size!==currentReviewedAssessmentIds.length||
   x.assessments.some(r=>!currentReviewedAssessmentIds.includes(r.assessmentId))||
   !x.differences.length||new Set(x.differences.map(r=>r.differenceId)).size!==x.differences.length||
   x.differences.some(r=>r.amount==='0.000000'||r.currency!==x.differences[0]!.currency))
  throw new Error(p+': area evidence does not match the current reviewed uncorrected cohort');
 return x;
}
@Component({
 selector:'audit-native-difference-area-summary',
 imports:[MatButtonModule,...SHARED],
 template:`
 <section class="panel" aria-label="Audit differences area summary">
   <h2>Audit differences area summary</h2>
   <p>Only evaluated uncorrected differences and the current reviewed aggregate are shown here. Other workpapers, schedules, samples, confirmations and blocking evidence were not assessed in this view. This is not an audit-readiness determination.</p>
   <button matButton type="button" [disabled]="summary.loading()" (click)="summary.reload()">Refresh verified area summary</button>
   <audit-state [loading]="summary.loading()" [error]="summary.error()" label="signed aggregate and evaluated differences for this audit area" />
   @if(summary.data();as x){
      <h3>{{x.sectionNumber}} · {{x.sectionTitle}}</h3>
      @for(a of x.assessments;track a.assessmentId){
        <article [attr.data-area-assessment-id]="a.assessmentId"><h4>Reviewed uncorrected aggregate · revision {{a.revision}}</h4><p>{{a.conclusion}}</p></article>
      }
      <h4>Evaluated uncorrected differences</h4>
      <ul>@for(d of x.differences;track d.differenceId){
        <li [attr.data-area-difference-id]="d.differenceId">{{d.differenceType}} · {{d.amount}} {{d.currency}} · <code>{{d.differenceId}}</code></li>
      }</ul>
   }
 </section>`,
})
export class NativeDifferenceAreaSummary {
 readonly engagementId=input.required<string>();
 readonly reviewedAssessmentIds=input.required<readonly string[]>();
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 private readonly allowed=computed(()=>!!this.session.current()?.staff&&!!this.engagementId()&&this.reviewedAssessmentIds().length>0);
 readonly summary=this.api.resource(()=>this.allowed()?'/api/ui/engagements/'+this.engagementId()+'/fieldwork/areas/AUDIT_DIFFERENCES/summary':null,
  (v,p)=>decodeNativeDifferenceArea(v,p,this.engagementId(),this.reviewedAssessmentIds()));
}
