import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { menuEntries } from '../../platform/menu-hint.js';
import { financeScope } from './fee-settlements-ui.js';

export const commercialMenu = (actor: StaffSessionActor) => menuEntries([
  [['leads', 'pipeline'], () => firmCommercialAuthority(actor)],
  [['fee-settlements'], () => financeScope(actor)],
]);
