import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { projectProgressArtifact } from '../src/modules/microsoft365/project-progress.generated.js';
import { projectProgress } from '../src/modules/microsoft365/project-progress.js';

const at = new Date('2026-12-16T15:51:34.000Z');
const payload = {
  version:1, sourceCommit:'a'.repeat(40), ledgerSha256:'b'.repeat(64), publishedAtUtc:at.toISOString(), excluded:1,
  cards:[{id:'T001',title:'A fictional completed task',status:'COMPLETED'},
    {id:'T002',title:'A fictional reviewed task',status:'IN_REVIEW'},
    {id:'T003',title:'A fictional reopened task',status:'REOPENED'}],
};
const seal = (value:typeof payload) => ({...value,digest:createHash('sha256').update(JSON.stringify(value)).digest('hex')});
const get = (value:unknown, delta=0) => projectProgress(value,new Date(at.getTime()+delta));

describe('published task-card progress',()=>{
  test('serves only actual task-card status with floor percent and no invented groups',()=>{
    const {snapshot,untracked}=get(seal(payload));
    expect(snapshot).toMatchObject({completed:1,active:1,pending:1,blocked:0,completionPercent:33,
      auditPhases:[],modules:[],auditTasks:[],sharedCompleted:1,publicationAgeDays:0,freshnessWindowDays:30,isStale:false});
    expect(snapshot.sharedTasks).toEqual(snapshot.tasks);
    expect(untracked.some(row=>row.name.includes('Not-applicable'))).toBe(true);
    expect(get(projectProgressArtifact).snapshot.tasks).toHaveLength(167);
  });
  test('retains stale status after exactly 30 days and refuses excessive future publication time',()=>{
    expect(get(seal(payload),30*86_400_000).snapshot.isStale).toBe(false);
    expect(get(seal(payload),30*86_400_000+1).snapshot.isStale).toBe(true);
    expect(get(seal(payload),-300_000).snapshot.publicationAgeDays).toBe(0);
    expect(()=>get(seal(payload),-300_001)).toThrow();
  });
  test('rejects missing, mismatched, duplicate or noncanonical inventory, with no placeholder rows',()=>{
    for(const invalid of [null,{}, {...seal(payload),digest:'c'.repeat(64)},
      seal({...payload,cards:[payload.cards[0]!,payload.cards[0]!]}),
      seal({...payload,cards:[...payload.cards].reverse()}),
      seal({...payload,cards:[]}),seal({...payload,publishedAtUtc:'2026-02-30T15:51:34.000Z'})]) {
      try { get(invalid); throw new Error('unexpected artifact acceptance'); }
      catch(error) {
        expect((error as {getResponse:()=>unknown}).getResponse()).toMatchObject({code:'progress.unavailable'});
      }
    }
  });
});
