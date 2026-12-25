import { firmAdministrator } from '../../platform/authorization.js';
import { financeAuthority } from './billing.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { menuEntries } from '../../platform/menu-hint.js';
import { nativeTimeWorkspace } from './native-time-workspace.js';
import { decodeTimeQuery } from './native-time-input.js';
import { practiceAnalyticsReader } from './practice-analytics.js';
import { planningReader } from './resource-planning.js';
import { libraryCatalogue } from './technical-library.js';

export const practiceMenu = (actor: StaffSessionActor) => menuEntries([
  [['resources'], () => planningReader(actor)],
  [['time'], () => nativeTimeWorkspace(actor, decodeTimeQuery({}))],
  [['firm-ledger', 'firm-invoices'], () => financeAuthority(actor, 'BILLING', null)],
  [['firm-books'], async () => await financeAuthority(actor, 'MANAGER', null) || await financeAuthority(actor, 'REVIEWER', null)],
  [['analytics'], () => practiceAnalyticsReader(actor)],
  // Everybody may open the library. It has an entry once it holds something for them.
  [['technical-library'], async () => (await libraryCatalogue(actor)).length > 0 || await firmAdministrator(actor)],
  [['administration', 'users-access', 'microsoft365', 'operations'], () => firmAdministrator(actor)],
]);
