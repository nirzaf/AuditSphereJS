import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

type Credentials=Record<string,string>;
export async function approveNativePlanningBasisFixture(args:{
  origin:string;clientId:string;engagementId:string;approverId:string;reviewerId:string;
  preparer:Credentials;reviewer:Credentials;approver:Credentials;
  // A second basis in the same firm needs its own taxonomy name, because mapping selects one approved version by name.
  taxonomyName?:string;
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
  const taxonomy=await createTaxonomyVersion(reviewerId,engagementId,{name:args.taxonomyName??'Synthetic-Planning-160',lines:[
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


/** Exercise the actual accepted source and reviewed procedures, then discard the
 * start so the remaining planning scenarios can use the same disposable audit. */
export async function verifyPeriodPlanApproval(scope: { firmId: string; clientId: string; engagementId: string },
  basis: Awaited<ReturnType<typeof approveNativePlanningBasisFixture>>, preparerId: string, reviewerId: string, grantedBy: string) {
  const { engagementId } = scope;
  const server = await import('@auditsphere/server');
  const { db } = server;
  const { driveWorkprogram } = await import('../../../tests/integration/workprogram.js');
  const { acceptedPeriodBalance } = await import('../../../packages/server/src/modules/fieldwork/public.js');
  const { evaluateEvidence, approvedPeriodWorkprogramBasis } = await import('../../../packages/server/src/modules/governance/lifecycle.js');
  const planningEngagement = await db.engagement.findUniqueOrThrow({ where: { id: engagementId } });
  const { periodStart, periodEnd } = planningEngagement;
  assert.ok(periodStart && periodEnd);
  assert.equal(await acceptedPeriodBalance(db, scope, periodStart, periodEnd), false, 'two bases cannot be selected by date alone');
  assert.equal(await acceptedPeriodBalance(db, scope, periodStart, periodEnd, { periodId: basis.period, datasetId: randomUUID() }), false);
  assert.equal(await acceptedPeriodBalance(db, scope, periodStart, periodEnd, { periodId: basis.period, datasetId: basis.dataset }), true);
  const startPlan = await evaluateEvidence(db, planningEngagement, 'START_FIELDWORK', reviewerId);
  assert.equal(startPlan.values.materialityPeriodMappingId, basis.mappingId, JSON.stringify(startPlan.unmet));
  assert.equal(startPlan.values.acceptedPeriodDatasetId, basis.dataset);
  assert.equal(startPlan.values.publicationId, undefined);
  assert.equal(startPlan.values.finalizedImports, undefined);
  assert.ok(startPlan.unmet.some(item => item.code === 'WORKPROGRAM_PLANNING_INCOMPLETE'));
  assert.equal(startPlan.planDigest, undefined);
  const changedPeriod = await evaluateEvidence(db, { ...planningEngagement, periodStart: new Date('2026-01-02') },
    'START_FIELDWORK', reviewerId);
  assert.ok(changedPeriod.unmet.some(item => item.code === 'MATERIALITY_STALE'));
  assert.equal(changedPeriod.values.acceptedPeriodDatasetId, undefined);

  const grants = await Promise.all([preparerId, reviewerId].map(userId => db.roleGrant.create({
    data: { ...scope, userId, capability: 'LIFECYCLE_COMMAND', grantedBy },
  })));
  try {
    await driveWorkprogram(server, { engagementId, preparerId, reviewerId, through: 'PLANNING_APPROVAL' });
    const discard = new Error('discard period planning approval');
    await assert.rejects(db.$transaction(async tx => {
      const partnerId = randomUUID();
      await tx.user.create({ data: { id: partnerId, email: 'period-partner@example.test', role: 'APPROVER' } });
      await assignPeriodTeam(tx, scope, partnerId, preparerId, reviewerId, grantedBy);
      const current = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
      const preview = await evaluateEvidence(tx, current, 'START_FIELDWORK', partnerId);
      assert.deepEqual(preview.unmet, []);
      assert.equal(preview.initialReview?.publication, null);
      assert.equal(preview.initialReview?.periodMappingVersion, 1);
      assert.equal(preview.initialReview?.accountingBasis, 'Accrual');
      assert.equal(preview.initialReview?.mandate, 'ACCEPTED_LETTER');
      assert.equal(await approvedPeriodWorkprogramBasis(tx, current, preparerId), null);
      const decision = await server.applyLifecycleCommand(engagementId, partnerId, {
        command: 'START_FIELDWORK', expectedVersion: current.version, expectedPlanDigest: preview.planDigest,
        idempotencyKey: randomUUID(), reason: 'Reviewed the selected accounting period and team',
      }, new server.UnitOfWork(tx));
      assert.deepEqual(decision, { state: 'FIELDWORK_EXECUTION', version: current.version + 1 });
      const row = await tx.engagementTransition.findFirstOrThrow({ where: { engagementId, command: 'START_FIELDWORK' } });
      const source = (row.evidence as { planningApproval: { source: Record<string, unknown> } }).planningApproval.source;
      assert.equal(source.basis, 'Accrual');
      assert.deepEqual([source.periodId, source.datasetId, source.mappingId, source.publicationId],
        [basis.period, basis.dataset, basis.mappingId, undefined]);
      const next = await evaluateEvidence(tx, current, 'REAPPROVE_PLAN', partnerId);
      assert.equal(next.unmet[0]?.code, 'PLANNING_UNCHANGED');
      const started = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId } });
      const proof = await approvedPeriodWorkprogramBasis(tx, started, preparerId);
      assert.ok(proof);
      assert.equal(proof.id, preview.values.approvedMaterialityAssessmentId);
      assert.equal(await approvedPeriodWorkprogramBasis(tx, { ...started, periodStart: new Date('2026-01-02') }, preparerId), null);
      assert.equal(next.previousAccountingBasis, 'Accrual');
      assert.equal(next.accountingBasis, 'Accrual');
      throw discard;
    }, { timeout: 30000 }), error => error === discard);
  } finally {
    await db.roleGrant.updateMany({ where: { id: { in: grants.map(g => g.id) } }, data: { revokedAt: new Date(), revokedBy: grantedBy } });
  }
}

export async function assignPeriodTeam(tx: import('@auditsphere/server').TransactionClient,
  scope: { firmId: string; clientId: string; engagementId: string }, partnerId: string,
  preparerId: string, reviewerId: string, grantedBy: string) {
  const { firmId } = scope;
  if (!await tx.membership.findFirst({ where: { ...scope, userId: partnerId, role: 'APPROVER' } }))
    await tx.membership.create({ data: { ...scope, userId: partnerId, role: 'APPROVER' } });
  for (const capability of ['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND'] as const)
    await tx.roleGrant.create({ data: { ...scope, userId: partnerId, capability, grantedBy } });
  const from = new Date('2025-01-01');
  for (const [userId, grade] of [[partnerId, 'ENGAGEMENT_PARTNER'], [reviewerId, 'AUDIT_MANAGER']] as const)
    await tx.practiceStaffGradeAssignment.create({ data: { firmId, userId, grade, effectiveFrom: from, assignedBy: grantedBy } });
  for (const [userId, staffingLevel, membershipRole] of [
    [partnerId, 'ENGAGEMENT_PARTNER', 'APPROVER'], [reviewerId, 'AUDIT_MANAGER', 'REVIEWER'], [preparerId, 'STAFF_ASSOCIATE', 'PREPARER'],
  ] as const) await tx.engagementStaffAssignment.create({ data: {
    id: randomUUID(), ...scope, userId, staffingLevel, membershipRole, assignedAt: from, assignedByUserId: grantedBy,
  } });
}
