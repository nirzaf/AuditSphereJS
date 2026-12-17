import { describe,expect,it } from 'vitest';
import { decodeNativeDifferenceArea } from './native-difference-area-summary';
const engagement='10000000-0000-4000-8000-000000000001',a='10000000-0000-4000-8000-000000000002',d='10000000-0000-4000-8000-000000000003';
const report={nativeAuditDifferencesAreaOnly:true,engagementId:engagement,areaCode:'AUDIT_DIFFERENCES',sectionNumber:19,sectionTitle:'Audit Differences & Adjustments',
 assessments:[{assessmentId:a,assessmentKind:'AGGREGATE_DIFFERENCES',conclusion:'Scoped reviewed conclusion',status:'REVIEWED',
 bookedAmount:null,auditedAmount:null,residualAmount:null,currency:null,revision:'2',preparedByMe:false}],
 differences:[{differenceId:d,differenceType:'FACTUAL',amount:'-2.500001',currency:'QAR',status:'EVALUATED',correctionState:null}],
 procedureCount:null,applicableProcedureCount:null,reviewedProcedureCount:null,procedures:null,scheduleCount:null,approvedScheduleCount:null,selectionCount:null,
 selectedItemCount:null,testedItemCount:null,exceptionItemCount:null,cutOffRecordedCount:null,cutOffExceptionCount:null,subsequentRecordedCount:null,
 subsequentMatchedCount:null,confirmationCount:null,confirmationClosedCount:null,workpapersReviewed:null,hasBlockingEvidence:null};
describe('reviewed uncorrected audit area summary',()=>{
 it('retains only genuine reviewed area facts and exact signed differences',()=>{
  expect(decodeNativeDifferenceArea(report,'summary',engagement,[a]).differences[0]?.amount).toBe('-2.500001');
 });
 it('requires the complete set of distinct current reviewed assessments regardless of stamp order',()=>{
  const b='41111111-aaaa-4bbb-8ccc-000000000002';
  const both={...report,assessments:[...report.assessments,{...report.assessments[0]!,assessmentId:b}]};
  expect(decodeNativeDifferenceArea(both,'summary',engagement,[b,a]).assessments).toHaveLength(2);
  expect(()=>decodeNativeDifferenceArea(report,'summary',engagement,[a,b])).toThrow();
  expect(()=>decodeNativeDifferenceArea({...report,assessments:[...report.assessments,...report.assessments]},'summary',engagement,[a,b])).toThrow();
 });
 it('rejects unsupported sections pretending zero or not blocking',()=>{
  for(const change of [{scheduleCount:0},{procedures:[]},{hasBlockingEvidence:false},{workpapersReviewed:true}])
    expect(()=>decodeNativeDifferenceArea({...report,...change},'summary',engagement,[a])).toThrow();
 });
 it('rejects different engagement, assessment or area and an empty fabricated difference population',()=>{
  expect(()=>decodeNativeDifferenceArea(report,'summary',d,[a])).toThrow();
  expect(()=>decodeNativeDifferenceArea(report,'summary',engagement,[d])).toThrow();
  expect(()=>decodeNativeDifferenceArea({...report,areaCode:'CASH_AND_BANK'},'summary',engagement,[a])).toThrow();
  expect(()=>decodeNativeDifferenceArea({...report,differences:[]},'summary',engagement,[a])).toThrow();
 });
});
