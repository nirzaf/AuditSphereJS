import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

type Credentials=Record<string,string>;
export async function approveNativePlanningBasisFixture(args:{
  origin:string;clientId:string;engagementId:string;approverId:string;reviewerId:string;
  preparer:Credentials;reviewer:Credentials;approver:Credentials;
}) {
  const {approveTaxonomyVersion,createTaxonomyVersion,validatePendingPeriods}=await import('@auditsphere/server');
  const {origin,clientId,engagementId,approverId,reviewerId,preparer,reviewer,approver}=args;
  const base=origin+'/api/ui';
  const client='/accounting/clients/'+clientId;
  const request=(path:string,auth:Credentials,body?:object)=>fetch(base+path,{
    method:body===undefined?'GET':'POST',headers:{...auth,...(body?{'content-type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),
  });
  const json=async(response:Response)=>{assert.equal(response.status,200,await response.clone().text());return response.json();};
  const status=async(response:Response,expected:number)=>assert.equal(response.status,expected,await response.clone().text());
  const profile=await json(await request(client,preparer));
  if(!profile.profile) await json(await request(client+'/profile',preparer,{
    profileId:null,revision:'0',jurisdiction:'QA',currency:'QAR',fiscalMonth:1,fiscalDay:1,
    sourceSystem:'External ERP',sourceIdentifier:'HQ',sourceMode:'EXTERNAL_SOURCE',reviewed:true,
  }));
  else assert.equal(profile.profile.currency,'QAR');
  const period=(await json(await request(client+'/periods',preparer,{
    code:'2026',start:'2026-01-01',end:'2026-12-31',basis:'Accrual',currency:'QAR',reviewed:true,
  }))).id;
  const chart=(await json(await request(client+'/charts',preparer,{
    latestVersion:'0',sourceScope:'ERP',effectiveFrom:'2026-01-01',reviewed:true,
  }))).id;
  const chartPath=client+'/charts/'+chart;
  await status(await request(chartPath+'/accounts',preparer,{version:'1',reviewed:true,accounts:[
    {stableIdentity:'FSA-CASH-160',accountCode:'001',accountName:'Cash',accountType:'ASSET',isPosting:true,normalBalance:'DEBIT'},
    {stableIdentity:'FSA-CAP-160',accountCode:'002',accountName:'Capital',accountType:'EQUITY',isPosting:true,normalBalance:'CREDIT'},
  ]}),204);
  const chartPreview=await json(await request(chartPath+'/publication',reviewer));
  assert.equal(chartPreview.canPublish,true);
  await status(await request(chartPath+'/publish',reviewer,{version:'1',digest:chartPreview.digest,reviewed:true}),204);
  const taxonomy=await createTaxonomyVersion(reviewerId,engagementId,{name:'Synthetic-Planning-160',lines:[
    {code:'CASH',label:'Cash',statementSection:'ASSETS',sortOrder:1},
    {code:'CAP',label:'Capital',statementSection:'EQUITY',sortOrder:2},
  ]});
  await approveTaxonomyVersion(approverId,engagementId,taxonomy.id,{expectedVersion:taxonomy.version});
  const csv=['PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode',
    '2026,HQ,001,Cash,100000.000000,QAR,','2026,HQ,002,Capital,-100000.000000,QAR,'].join('\n');
  const intake='/engagements/'+engagementId+'/tb-intake';
  const upload=(action:string,preview?:{revision:string;fileSha256:string})=>{
    const form=new FormData();
    form.set('file',new Blob([csv],{type:'text/csv'}),'Synthetic-160.csv');
    if(preview) {
      form.set('reviewed','true');form.set('revision',preview.revision);form.set('fileSha256',preview.fileSha256);
    }
    return fetch(base+intake+'/'+action,{method:'POST',headers:preparer,body:form});
  };
  const preview=(await json(await upload('preview'))).value;
  await json(await upload('import',preview));
  assert.ok(await validatePendingPeriods()>=1);
  const reconcile=(await json(await upload('reconcile'))).value;
  const dataset=reconcile.periods[0].datasetId;
  assert.ok(dataset);
  const acceptance='/datasets/'+dataset+'/source/acceptance';
  const source=await json(await request(acceptance,reviewer));
  assert.equal(source.canAccept,true);
  const approvedSource=(await json(await request(acceptance,reviewer,{
    revision:source.revision,evidenceReference:'Independently reviewed synthetic TB source',reviewed:true,
  }))).value;
  const mappingId=(await json(await request('/datasets/'+dataset+'/draft-mapping',preparer,{
    taxonomyVersion:taxonomy.name,allocations:[{accountCode:'001',destination:'CASH',section:'ASSETS'},
      {accountCode:'002',destination:'CAP',section:'EQUITY'}],
  }))).value;
  const approvalPath='/accounting/mappings/'+mappingId+'/approval';
  const mapping=await json(await request(approvalPath,reviewer));
  await json(await request(approvalPath,reviewer,{revision:mapping.revision,reviewed:true}));
  const approvedMap=await json(await request(approvalPath,reviewer));
  const plan='/engagements/'+engagementId+'/audit-plan';
  const current=await json(await request(plan+'?mappingId='+mappingId,preparer));
  const pins={mappingId,expectedDatasetId:dataset,expectedMappingVersion:'1',expectedDatasetDigest:current.materialitySource.datasetDigest};
  const commands=plan+'/commands/';
  const decision=async(auth:Credentials,action:string,fields:object,query:string)=>{
    const context=await json(await request(commands+'state?action='+action+'&'+query,auth));
    assert.equal(context.canProceed,true);
    const body={requestId:randomUUID(),reviewBasis:context.reviewBasis,reviewed:false,expectedRequestHash:null,fields:{
      action,calculate:null,round:null,approve:null,createRisk:null,assessRisk:null,assignRiskOwner:null,
      clearRisk:null,linkProcedureRisk:null,...fields,
    }};
    const review=(await json(await request(commands+'preview',auth,body))).value;
    return (await json(await request(commands+'actions',auth,{
      ...body,reviewed:true,expectedRequestHash:review.requestHash,fields:review.canonicalInput,
    }))).value;
  };
  const calculated=await decision(reviewer,'CALCULATE_MATERIALITY',{calculate:{...pins,benchmarkKind:'TOTAL_ASSETS',
    destinationCode:null,ratePercent:'1',performancePercent:'75',trivialPercent:'5',
    rationale:'Synthetic FSA total assets benchmark',qualitativeConsiderations:'Synthetic ordinary assessment',
  }},new URLSearchParams(pins).toString());
  const assessed=await decision(approver,'APPROVE_MATERIALITY',{approve:{assessmentId:calculated.result.resultId}},
    'assessmentId='+calculated.result.resultId);
  assert.equal(assessed.result.materiality.state,'APPROVED');
  return {period,dataset,mappingId,approvedSource,approvedMap,assessed};
}
