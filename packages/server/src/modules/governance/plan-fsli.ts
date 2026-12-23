import { Decimal6 } from '../../platform/decimal6.js';
import { riskBand } from './materiality.js';

type Line = { destinationCode: string; statementSection: string; auditArea: string | null;
  sourceAccountCode: string; amount: string };
type Indicator = { area: string; accountCode: string | null; significantRisk: boolean;
  fraudRisk: boolean; criticalEstimate: boolean; highInherentRisk: boolean };

type Flags = Omit<Indicator, 'area' | 'accountCode'>;

function combine(left?: Flags, right?: Flags): Flags {
  return {
    significantRisk: !!(left?.significantRisk || right?.significantRisk),
    fraudRisk: !!(left?.fraudRisk || right?.fraudRisk),
    criticalEstimate: !!(left?.criticalEstimate || right?.criticalEstimate),
    highInherentRisk: !!(left?.highInherentRisk || right?.highInherentRisk),
  };
}

const roles = {
  GREEN: ['Staff Associate', 'Standard review'],
  AMBER: ['Senior Auditor or above', 'Audit Manager'],
  RED: ['Audit Manager or above', 'Engagement Partner'],
} as const;

// Each allocation contributes its signed amount once. Classify the net balance
// within each destination, section and area, never the sum of absolute amounts.
export function planFsli(lines: Line[], thresholds: { currency: string; tolerableError: string; planningMateriality: string },
  indicators: Indicator[]) {
  const te = Decimal6.from(thresholds.tolerableError);
  const pm = Decimal6.from(thresholds.planningMateriality);
  if (!te.isPositive() || pm.compare(te) < 0) return [];
  const areas = new Map<string, Flags>();
  const accounts = new Map<string, Flags>();
  for (const risk of indicators) {
    const key = risk.area.trim().toUpperCase();
    if (key) areas.set(key, combine(areas.get(key), risk));
    if (risk.accountCode) accounts.set(risk.accountCode, combine(accounts.get(risk.accountCode), risk));
  }
  const groups = new Map<string, { destinationCode: string; statementSection: string; auditArea: string | null;
    balance: Decimal6; risks: Flags }>();
  for (const line of lines) {
    const { destinationCode, statementSection, auditArea } = line;
    const key = JSON.stringify([destinationCode, statementSection, auditArea]);
    let group = groups.get(key);
    if (!group) {
      const risks = combine(areas.get(destinationCode.trim().toUpperCase()), areas.get(auditArea?.trim().toUpperCase() ?? ''));
      group = { destinationCode, statementSection, auditArea, balance: Decimal6.zero(), risks };
      groups.set(key, group);
    }
    group.balance = group.balance.add(Decimal6.from(line.amount));
    const account = accounts.get(line.sourceAccountCode);
    if (account) group.risks = combine(group.risks, account);
  }
  return [...groups.values()].map(({ destinationCode, statementSection, auditArea, balance, risks }) => {
    const { significantRisk, fraudRisk, criticalEstimate, highInherentRisk } = risks;
    const band = riskBand({ balance, tolerableError: te, planningMateriality: pm },
      significantRisk || highInherentRisk, fraudRisk, criticalEstimate);
    const causes = [significantRisk && 'significant risk', fraudRisk && 'fraud risk',
      criticalEstimate && 'critical estimate', highInherentRisk && 'high inherent risk'].filter(Boolean);
    const explanation = causes.length ? 'Red due to ' + causes.join(', ') + '.'
      : band === 'RED' ? 'Absolute balance meets or exceeds overall materiality.'
      : band === 'AMBER' ? 'Absolute balance meets performance materiality and is below overall materiality.'
      : 'Absolute balance is below performance materiality.';
    const [performerRole, reviewerRole] = roles[band];
    return { destinationCode, statementSection, auditArea, balance: balance.toFixed(), absoluteBalance: balance.abs().toFixed(),
      currency: thresholds.currency, tolerableError: te.toFixed(), planningMateriality: pm.toFixed(),
      band, criticalEstimate, highInherentRisk, significantRisk, fraudRisk, performerRole, reviewerRole, explanation };
  });
}
