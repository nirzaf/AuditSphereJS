import type { Prisma } from '../../generated/prisma/client.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { engagementSettingsAt } from '../../platform/firm-settings.js';
import type { MaterialityRanges } from './materiality.js';

/** The materiality ranges of an engagement at a point in time: its own, its service's, the firm's, or the requirements'. */
export async function materialityRangesAt(tx: Pick<Prisma.TransactionClient, 'firmSettingRevision' | 'engagement'>, firmId: string, engagementId: string, at: Date): Promise<MaterialityRanges> {
  const values = await engagementSettingsAt(tx, firmId, engagementId, 'MATERIALITY', at);
  const range = (min: string, max: string) => ({ min: Decimal6.from(min), max: Decimal6.from(max) });
  return { REVENUE: range(values.revenueMin, values.revenueMax), PROFIT_BEFORE_TAX: range(values.profitMin, values.profitMax),
    TOTAL_ASSETS: range(values.assetsMin, values.assetsMax), NET_ASSETS: range(values.netAssetsMin, values.netAssetsMax),
    performance: range(values.performanceMin, values.performanceMax), trivial: range(values.trivialMin, values.trivialMax) };
}
