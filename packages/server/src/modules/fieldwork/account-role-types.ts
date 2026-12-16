const compatible: Readonly<Record<string, readonly string[]>> = {
  AR: ['ASSET'], AP: ['LIABILITY'], TAX_RECOVERABLE: ['ASSET'], TAX_PAYABLE: ['LIABILITY'], REVENUE: ['INCOME'],
  PURCHASE_EXPENSE: ['EXPENSE'], PURCHASE_ASSET: ['ASSET'], RETAINED_EARNINGS: ['EQUITY'],
  ROUNDING: ['INCOME','EXPENSE'], FX: ['INCOME','EXPENSE'],
};
export function supportsAccountRole(role: string, type: string) {
  return Object.hasOwn(compatible, role) && compatible[role]!.includes(type);
}
export const supportedRoles = Object.freeze(Object.keys(compatible));
