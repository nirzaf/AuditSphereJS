import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, nat, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

const TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;
type AccountType = typeof TYPES[number];
const NAMES: Readonly<Record<AccountType, string>> = { ASSET: 'Asset', LIABILITY: 'Liability', EQUITY: 'Equity', INCOME: 'Income', EXPENSE: 'Expense' };
export const suggestedAccounts = obj({ trialBalances: nat, accounts: arr(obj({ accountCode: str(100), accountName: str(500), accountType: oneOf(...TYPES), sure: bool }), 2000) });

/** Takes the accounts of the accepted trial balances over into a draft chart. A person checks the type of each one. */
@Component({
  selector: 'audit-chart-from-trial-balance',
  imports: [MatButtonModule, ...SHARED],
  styles: `
    select { min-inline-size: 9rem; }
    .check { display: flex; align-items: start; gap: .5rem; margin-block: .75rem; }
    td { overflow-wrap: anywhere; }
  `,
  template: `
    @if (!open()) { <button matButton="outlined" type="button" (click)="open.set(true)">Take the accounts over from the trial balance</button> }
    @else {
    <h4>Accounts of the trial balance</h4>
    <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="accounts of the trial balance" />
    @if (message()) { <p role="alert" class="error-text">{{ message() }}</p> }
    @if (state.data(); as d) {
      @if (!d.trialBalances) { <p>No trial balance of this client is accepted yet. Accept one first, or add the accounts one by one.</p> }
      @else if (!d.accounts.length) { <p>The draft chart has every account of the accepted trial balances.</p> }
      @else {
        <p>{{ d.accounts.length }} accounts are not in this draft yet. The type comes from the number and the side of the balance. Check every line, above all those marked "Check".</p>
        <div class="table-scroll" role="region" tabindex="0" aria-label="Accounts to take over"><table>
          <thead><tr><th scope="col">Code</th><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Note</th></tr></thead>
          <tbody>
            @for (account of rows(); track account.accountCode; let i = $index) {
              <tr><td>{{ account.accountCode }}</td><td>{{ account.accountName }}</td>
                <td><select [attr.aria-label]="'Type of ' + account.accountCode" [value]="account.accountType" (change)="change(i, $any($event.target).value)" [disabled]="busy()">
                  @for (type of types; track type) { <option [value]="type" [selected]="type === account.accountType">{{ names[type] }}</option> }
                </select></td><td>{{ account.sure ? '' : 'Check' }}</td></tr>
            }
          </tbody></table></div>
        <label class="check"><input type="checkbox" [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set($any($event.target).checked)" /> I checked the type of every account.</label>
        <button matButton="filled" type="button" (click)="save()" [disabled]="busy() || !reviewed()">Add {{ d.accounts.length }} accounts to the draft</button>
      }
    }
    }
  `,
})
export class ChartFromTrialBalance {
  readonly clientId = input.required<string>();
  readonly chartId = input.required<string>();
  readonly version = input.required<string>();
  readonly saved = output<void>();
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly types = TYPES;
  protected readonly names = NAMES;
  private readonly path = computed(() => `/api/ui/accounting/clients/${this.clientId()}/charts/${this.chartId()}`);
  protected readonly open = linkedSignal({ source: this.path, computation: () => false });
  protected readonly state = this.api.resource(() => this.open() ? `${this.path()}/suggested-accounts` : null, suggestedAccounts);
  protected readonly rows = linkedSignal(() => (this.state.data()?.accounts ?? []).map(account => ({ ...account })));
  protected readonly reviewed = linkedSignal({ source: this.state.data, computation: () => false });
  protected readonly busy = signal(false);
  protected readonly message = signal('');

  protected change(index: number, accountType: AccountType): void {
    this.reviewed.set(false);
    this.rows.update(rows => rows.map((row, i) => i === index ? { ...row, accountType, sure: true } : row));
  }
  protected async save(): Promise<void> {
    const path = this.path(), scope = this.session.staffScopeKey();
    if (this.busy() || !this.reviewed() || !this.rows().length) return;
    this.busy.set(true); this.message.set('');
    const outcome = await this.api.command<unknown>(`${path}/accounts`, { version: this.version(), reviewed: true, accounts: this.rows().map(row => ({
      stableIdentity: row.accountCode, accountCode: row.accountCode, accountName: row.accountName.slice(0, 200), accountType: row.accountType,
      normalBalance: ['ASSET', 'EXPENSE'].includes(row.accountType) ? 'DEBIT' : 'CREDIT', isPosting: true, parentStableIdentity: null })) });
    if (scope !== this.session.staffScopeKey() || path !== this.path()) return;
    this.busy.set(false);
    if (outcome.ok) this.saved.emit(); else this.message.set(outcome.message);
    this.state.reload();
  }
}
