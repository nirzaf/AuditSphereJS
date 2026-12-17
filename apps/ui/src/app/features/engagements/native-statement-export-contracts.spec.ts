import { describe,expect,it } from 'vitest';
import { decodeNativeStatementDrilldown,nativeContributionCsvHeader } from './native-statement-export-contracts';
const id='70fc555e-42a4-4dd9-b0ad-43b9b94bba0b',eng='bb6fc3b3-7174-4c27-b57a-0019d01324a1';
const line={destinationCode:'CASH',statementSection:'ASSETS',auditArea:'Cash',amount:'9999999999999.999999',sourceAccountCount:1,sourceAccounts:['001'],procedures:null};
const pos={title:'Statement of financial position',totalLabel:'Net assets',total:'0.000000',lines:[line]};
const mapped={nativeUnadjustedStatementOnly:true,engagementId:eng,basisRevision:'a'.repeat(64),mappingVersionId:id,mappingVersion:1,
  datasetDigest:'b'.repeat(64),currency:'QAR',balances:true,
  profitOrLoss:{title:'Statement of profit or loss',totalLabel:'Profit',total:'0.000000',lines:[]},financialPosition:pos};
describe('full native mapped statement drill-down',()=>{
  it('preserves exact native mapping/amounts and source contribution rows',()=>{
    expect(decodeNativeStatementDrilldown(mapped,'statement').financialPosition.lines[0]?.amount).toBe('9999999999999.999999');
    expect(nativeContributionCsvHeader.split(',')).toHaveLength(17);
  });
  it('does not infer professional procedure coverage, exact amounts or absent account identities',()=>{
    expect(()=>decodeNativeStatementDrilldown({...mapped,nativeUnadjustedStatementOnly:false},'statement')).toThrow();
    expect(()=>decodeNativeStatementDrilldown({...mapped,financialPosition:{...pos,lines:[{...line,procedures:[]}]}},'statement')).toThrow();
    expect(()=>decodeNativeStatementDrilldown({...mapped,financialPosition:{...pos,lines:[{...line,amount:1}]}},'statement')).toThrow();
    expect(()=>decodeNativeStatementDrilldown({...mapped,financialPosition:{...pos,lines:[{...line,sourceAccounts:['001','001']}]}},'statement')).toThrow();
  });
});
