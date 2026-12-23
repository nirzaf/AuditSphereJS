import { ConsolidationUiController } from './consolidation-ui-controller.js';
import { NativeInvoiceUiController } from './native-invoice-ui-controller.js';
import { NativeLedgerUiController } from './native-ledger-ui-controller.js';
import { AccountingPeriodUiController } from './accounting-period-ui-controller.js';
import { AccountingSetupUiController } from './accounting-setup-ui-controller.js';
import { LedgerIntakeUiController } from './ledger-intake-ui-controller.js';
import { PreparationUiController } from './preparation-ui-controller.js';
import { AdjustmentJournalUiController } from './adjustment-journal-ui-controller.js';
import { MappingStatementUiController } from './mapping-statement-ui-controller.js';
import { WorkpaperUiController } from './workpaper-ui-controller.js';

/** The staff accounting and fieldwork routes under `api/ui`, one controller for each use case. */
export const PERIOD_UI_CONTROLLERS = [
  ConsolidationUiController,
  NativeInvoiceUiController,
  NativeLedgerUiController,
  AccountingPeriodUiController,
  AccountingSetupUiController,
  LedgerIntakeUiController,
  PreparationUiController,
  AdjustmentJournalUiController,
  MappingStatementUiController,
  WorkpaperUiController,
];
