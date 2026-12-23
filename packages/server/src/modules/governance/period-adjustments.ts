import { Decimal6 } from '../../platform/decimal6.js';
import { moneySchema } from '@auditsphere/contracts';
import { z } from 'zod';

export const periodAdjustmentsSchema = z.array(z.strictObject({
  description: z.string().trim().min(3).max(200),
  amount: moneySchema.refine(value => !Decimal6.from(value).isZero()).transform(value => Decimal6.from(value).toFixed(6)),
  reason: z.string().trim().min(10).max(500),
})).min(1).max(20);
