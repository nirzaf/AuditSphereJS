import type { StaffSessionActor } from '../../platform/staff-session.js';
import { menuEntries } from '../../platform/menu-hint.js';
import { accountingClients } from './accounting-profile.js';
import { consolidationReader } from './consolidation-groups.js';
import { currencyCatalogue } from './currency-configuration.js';
import { accountingNativeDifferences } from './native-audit-differences.js';
import { readNativeControlledCatalogue } from './native-controlled-catalogue.js';
import { journalAccess } from './period-journal.js';
import { mappingReader } from './period-mapping.js';
import { remeasurementAccess } from './remeasurement.js';

export const accountingMenu = (actor: StaffSessionActor) => menuEntries([
  [['accounting', 'roll-forward', 'restatements'], () => accountingClients(actor, { pageSize: '1' })],
  [['mappings'], () => mappingReader(actor)],
  [['adjustments', 'evidence'], () => journalAccess(actor)],
  [['differences'], () => accountingNativeDifferences(actor, {})],
  [['fx-policies'], () => currencyCatalogue(actor)],
  [['fx-remeasurement'], () => remeasurementAccess(actor)],
  [['consolidation'], () => consolidationReader(actor)],
  [['program-library'], () => readNativeControlledCatalogue(actor, { view: 'library' })],
]);
