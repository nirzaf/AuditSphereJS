import { expect, it } from 'bun:test';
import { clientChartDigest } from '../src/modules/fieldwork/client-chart.js';

it('matches ChartPublicationQuery with accounts in UUID order and commits the parent and alias', () => {
  const root = { id: '11111111-1111-4111-8111-111111111111', stableIdentity: 'assets', accountCode: '010',
    accountName: 'أصول & other', accountType: 'ASSET', normalBalance: 'DEBIT', isPosting: false, parentAccountId: null, status: 'ACTIVE' };
  const child = { ...root, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', stableIdentity: 'cash',
    accountCode: '011', accountName: 'Cash', isPosting: true, parentAccountId: root.id };
  const alias = { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', clientAccountId: child.id,
    sourceSystem: 'ERP', aliasCode: '11', aliasName: 'Cash "bank"' };
  const hash = clientChartDigest([child, root], [alias]);
  // docs/evidence/C09/chart-digest-reference.ps1
  expect(hash).toBe('ce8b6fd7696fde673f6c05caf305bf6bfccd56d1f814452ae80f04d1a647f439');
  expect(clientChartDigest([root, child], [alias])).toBe(hash);
  expect(clientChartDigest([root, { ...child, parentAccountId: null }], [alias])).not.toBe(hash);
  expect(clientChartDigest([root, child], [{ ...alias, aliasName: 'Changed' }])).not.toBe(hash);
});
