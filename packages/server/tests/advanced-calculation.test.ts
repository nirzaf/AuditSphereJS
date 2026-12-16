import { expect, test } from 'bun:test';
import { calculateAdvanced } from '../src/modules/fieldwork/advanced-calculation.js';

// .NET 11 AdvancedConsolidationExecutionCalculator at a4bbafa0, five source golden inputs.
const cases = [
  ['OWNERSHIP_CHANGE_V1', 'aa6f58b49bec3b90643d89575f969ed4bfe32316a89afb0a10349e17a7ad4d18',
    '{"effectiveDate":"2026-06-30","previousOwnershipPercent":80,"newOwnershipPercent":60,"consideration":10,"fairValueRetainedInterest":0,"carryingNetAssets":100,"carryingNci":20,"controlLost":false,"statementLines":[{"code":"NCI_MOVEMENT","comparativeAmount":0,"currentAmount":20},{"code":"OWNERSHIP_CHANGE_GAIN_LOSS","comparativeAmount":0,"currentAmount":0},{"code":"EQUITY","comparativeAmount":0,"currentAmount":-20}]}'],
  ['ACQUISITION_NCI_V1', 'f99937d9efc441b4576cba232e77eb05d903eb93519c1c2c82bfff00aa96aaf6',
    '{"acquisitionDate":"2026-01-01","controlDate":"2026-01-15","consideration":120,"nciAtAcquisition":20,"fairValueNetAssets":100,"openingReserves":8,"fairValueAdjustments":10,"nciOpening":20,"nciProfit":5,"nciOci":2,"nciDistributions":3,"statementLines":[{"code":"NET_ASSETS","comparativeAmount":20,"currentAmount":14},{"code":"NCI","comparativeAmount":-20,"currentAmount":-24},{"code":"GOODWILL","comparativeAmount":0,"currentAmount":30},{"code":"PARENT_EQUITY","comparativeAmount":0,"currentAmount":-20}]}'],
  ['NESTED_GROUP_V1', '118bda000adf2a057575509e7e077f0b711f3c68a10cea9c0ccc68cb6d362b2d',
    '{"components":[{"economicEntityKey":"PARENT","sourceScopeVersionId":"00000000-0000-0000-0000-000000000101","includedDirectly":true},{"economicEntityKey":"SUBSIDIARY","sourceScopeVersionId":"00000000-0000-0000-0000-000000000102","includedDirectly":false}],"statementLines":[{"code":"GROUP_BALANCE","comparativeAmount":0,"currentAmount":0}]}'],
  ['ASSET_TRANSFER_ELIMINATION_V1', 'a3f9a418fc8b6f16bf6b01b4e971e55ac03dbdb3f9fbfb94d52aaea516f99365',
    '{"unrealizedProfit":30,"postTransferDepreciation":6,"taxRate":0.25,"statementLines":[{"code":"ASSET_TRANSFER_ELIMINATION","comparativeAmount":0,"currentAmount":-18},{"code":"EQUITY","comparativeAmount":0,"currentAmount":18}]}'],
  ['FOREIGN_CURRENCY_RESERVE_V1', '29ab346bdb620695490d23fed90147770f701c953cc74c7766e386471618ffbe',
    '{"openingNetAssets":100,"closingNetAssets":130,"currentProfit":20,"openingRate":3.6,"closingRate":3.7,"averageRate":3.65,"openingTranslationReserve":5,"functionalCurrency":"USD","presentationCurrency":"QAR","statementLines":[{"code":"TRANSLATION_RESERVE","comparativeAmount":-5,"currentAmount":-53},{"code":"BALANCING_EQUITY","comparativeAmount":5,"currentAmount":53}]}'],
] as const;

for (const [method, expected, json] of cases) test('reference output and independent balance checks for ' + method, () => {
  expect(calculateAdvanced(method, json).outputDigest).toBe(expected);
  const input = JSON.parse(json);
  input.statementLines.reverse();
  expect(calculateAdvanced(method, JSON.stringify(input)).outputDigest).toBe(expected);
  input.statementLines.push({ ...input.statementLines[0], code: input.statementLines[0].code.toLowerCase() });
  expect(() => calculateAdvanced(method, JSON.stringify(input))).toThrow();
  input.statementLines.pop();
  input.statementLines[0].comparativeAmount = 999;
  expect(() => calculateAdvanced(method, JSON.stringify(input))).toThrow();
});

test('checks method inputs even when both statements still balance', () => {
  for (const [method, , json] of cases) {
    const value = JSON.parse(json);
    if (value.components) value.components[1].economicEntityKey = ' parent ';
    else {
      value.statementLines[0].currentAmount = 0;
      value.statementLines[1].currentAmount = 0;
      for (const line of value.statementLines) line.currentAmount = 0;
    }
    expect(() => calculateAdvanced(method, JSON.stringify(value))).toThrow();
  }
});

test('separate periods retain exact decimal tokens and round ties to even', () => {
  const json = '{"unrealizedProfit":0.000003,"postTransferDepreciation":0,"taxRate":0.5,' +
    '"comparativeStatement":[{"code":"ASSET_TRANSFER_ELIMINATION","amount":0},{"code":"E","amount":0}],' +
    '"currentStatement":[{"code":"E","amount":0.000001},{"code":"asset_transfer_elimination","amount":-0.000001}]}';
  const result = calculateAdvanced('ASSET_TRANSFER_ELIMINATION_V1', json);
  expect(result.outputManifest).toContain('0.000003|0.000000|0.000002|-0.000001');
  expect(result.currentStatementJson).toContain('"amount":-0.000001');
  expect(() => calculateAdvanced('ASSET_TRANSFER_ELIMINATION_V1', json.replace('asset_transfer_elimination','wrong'))).toThrow();
  expect(() => calculateAdvanced('ASSET_TRANSFER_ELIMINATION_V1', json.replace('0.5','"0.5"'))).toThrow();
});
