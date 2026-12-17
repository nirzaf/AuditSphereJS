import {describe,expect,it} from 'vitest';
import {decodeIndependentLibrary,decodeIndependentSection} from './native-independent-catalogue-contracts';

const id=(n:number)=>'ae540000-0000-4000-8000-'+String(n).padStart(12,'0');
const policy={id:id(1),reference:'synthetic-authority',sourceHash:'a'.repeat(64),contentDigest:'b'.repeat(64),
  effectiveFrom:'2026-12-16T00:00:00Z',validUntil:'2027-01-01T00:00:00Z',programCode:'NATIVE-INDEPENDENT-SYN'};
const ver={programVersionId:id(2),programCode:policy.programCode,version:'SYN-v1',status:'PUBLISHED',sourceHash:policy.sourceHash,
  contentDigest:policy.contentDigest,procedureCount:1,sectionCount:1,createdByUserId:id(3),approvedByUserId:id(4),
  publicationReviewReference:'synthetic independent review',createdAt:'2026-12-16T10:00:00Z',approvedAt:'2026-12-17T10:00:00Z'};
const summary={sectionNumber:1,sectionTitle:'Synthetic control section',procedureCount:1,assertions:['Synthetic assertion']};
const page={nativeIndependentCatalogueOnly:true,policy,canPrepare:false,canPublish:false,canPublishSelected:false,
  versions:[ver],selectedVersion:ver,sections:[summary]};
describe('authenticated independent catalogue only',()=>{
  it('rejects a missing pin or marker, original-style payload, improper publication and mismatched section counts',()=>{
    expect(decodeIndependentLibrary(page,'library').selectedVersion?.version).toBe('SYN-v1');
    const same={...ver,approvedByUserId:ver.createdByUserId};
    for(const invalid of [{...page,policy:null},{...page,nativeIndependentCatalogueOnly:false},
      {...page,policy:{...policy,programCode:'ORIGINAL'}},
      {...page,policy:{...policy,sourceHash:'f'.repeat(64)}},
      {...page,versions:[same],selectedVersion:same},{...page,sections:[{...summary,procedureCount:3}]},
      {...page,canPublish:true,canPublishSelected:true}])
      expect(()=>decodeIndependentLibrary(invalid,'library')).toThrow();
  });
  it('validates the exact bounded authored section without fabricating procedure coverage',()=>{
    const row={procedureId:id(5),sourceProcedureId:'SYN-ITEM-001',sectionNumber:1,sectionTitle:summary.sectionTitle,ordinal:1,
      sourceWording:'Synthetic independently authored item',applicabilityCondition:null,expectedEvidence:null};
    const section={nativeIndependentCatalogueOnly:true,policy,programVersionId:ver.programVersionId,sectionNumber:1,
      sectionTitle:summary.sectionTitle,items:[row],totalCount:1,page:1,pageSize:25};
    expect(decodeIndependentSection(section,'section').items[0].sourceProcedureId).toBe(row.sourceProcedureId);
    expect(()=>decodeIndependentSection({...section,items:[{...row,sectionNumber:2}]},'section')).toThrow();
    expect(()=>decodeIndependentSection({...section,totalCount:2},'section')).toThrow();
    const last={...section,items:[{...row,ordinal:101}],page:2,pageSize:100,totalCount:101};
    expect(decodeIndependentSection(last,'section').items[0].ordinal).toBe(101);
    expect(decodeIndependentSection({...last,items:[],page:5},'section').items).toEqual([]);
    expect(()=>decodeIndependentSection({...last,page:6},'section')).toThrow();
    expect(()=>decodeIndependentSection({...last,page:1},'section')).toThrow();
  });
});
