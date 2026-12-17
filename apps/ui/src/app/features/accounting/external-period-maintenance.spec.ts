import { describe,expect,it } from 'vitest';
import { closedPeriodRequired,decodeBlockedRollForward,decodeExternalPeriods,decodeExternalReadiness } from './external-period-maintenance';
const client='10000000-0000-4000-8000-000000000001',period='10000000-0000-4000-8000-000000000002';
const row={id:period,clientId:client,clientName:'Synthetic client',periodCode:'FY26',startDate:'2026-01-01',endDate:'2026-12-31',
 status:'DRAFT',revision:'9007199254740993',priorPeriodCode:null} as const;
const index={nativeExternalPeriodMaintenanceReadOnly:true,restatementsAvailable:false,restatements:null,clients:[{id:client,name:row.clientName}],periods:[row]};
const detail={nativeExternalPeriodMaintenanceReadOnly:true,readinessAssessmentAvailable:false,clientId:client,periodId:period,periodCode:'FY26',
 periodStatus:'DRAFT',revision:row.revision,canClose:false,canDecideClose:false,canReopen:false,packageCount:1,blockers:[]};
describe('read-only external reporting periods',()=>{
 it('retains the exact revision and actual package count',()=>{
   expect(decodeExternalPeriods(index,'index').periods[0]?.revision).toBe(row.revision);
   expect(decodeExternalReadiness(detail,'detail',row).packageCount).toBe(1);
 });
 it('rejects unsupported rows, fake restatements and mismatched period membership',()=>{
   expect(()=>decodeExternalPeriods({...index,restatements:[]},'index')).toThrow();
   expect(()=>decodeExternalPeriods({...index,periods:[{...row,status:'CLOSED'}]},'index')).toThrow();
   expect(()=>decodeExternalPeriods({...index,periods:[{...row,clientName:'Wrong client'}]},'index')).toThrow();
 });
 it('rejects stale, unpinned and action-enabled readiness',()=>{
   expect(()=>decodeExternalReadiness({...detail,revision:'1'},'detail',row)).toThrow();
   expect(()=>decodeExternalReadiness({...detail,nativeExternalPeriodMaintenanceReadOnly:undefined},'detail',row)).toThrow();
   expect(()=>decodeExternalReadiness({...detail,canReopen:true},'detail',row)).toThrow();
   expect(()=>decodeExternalReadiness({...detail,readinessAssessmentAvailable:true},'detail',row)).toThrow();
 });
});

describe('exact blocked external roll-forward read',()=>{
 const pkg={id:'10000000-0000-4000-8000-000000000003',currency:'QAR',calculationHash:'b'.repeat(64)};
 const blocked={nativeExternalPeriodMaintenanceReadOnly:true,readinessAssessmentAvailable:false,clientId:client,periodId:period,
   action:'ROLL_FORWARD',restatementId:null,reviewBasis:'a'.repeat(64),canProceed:false,
   blockers:[closedPeriodRequired],periodStatus:'DRAFT',revision:row.revision,packages:[pkg]};
 it('retains exact real package identity and the source closed-period blocker without action authority',()=>{
   const state=decodeBlockedRollForward(blocked,'roll forward',row);
   expect(state.packages).toEqual([pkg]);
   expect(state.canProceed).toBe(false);
   expect(state.blockers).toEqual([closedPeriodRequired]);
 });
 it('rejects stale scope, fabricated readiness, closed or active state and invalid package pins',()=>{
   for(const change of [{clientId:period},{periodId:client},{canProceed:true},{periodStatus:'ACTIVE'},{revision:'1'},
     {blockers:[]},{restatementId:period},{reviewBasis:'absent'},{packages:[pkg,pkg]},
     {packages:[{...pkg,currency:'qqq'}]}]){
     expect(()=>decodeBlockedRollForward({...blocked,...change},'roll forward',row)).toThrow();
   }
 });
});
