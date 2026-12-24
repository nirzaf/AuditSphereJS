import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { arr, bool, obj, oneOf } from '../../core/decode';
import { SHARED } from '../../core/ui';

/** Each item, why it matters and where it is filled in. */
const ITEMS = {
  LETTERHEAD: { label: 'Firm letterhead', why: 'Every proposal and engagement letter shows it.', where: 'A Partner fills it in under Commercial settings', link: '/app/practice/commercial-settings' },
  PRICING: { label: 'Approved pricing limits', why: 'Quotations are checked against them.', where: 'Partners approve them under Commercial settings', link: '/app/practice/commercial-settings' },
  DATA_PLACE: { label: 'Where client data is kept', why: 'No engagement letter can be written without it.', where: 'A Partner records it under Commercial settings', link: '/app/practice/commercial-settings' },
  PORTAL_TERMS: { label: 'Terms of the client portal', why: 'No client contact can use the portal without them.', where: 'A Partner approves them under Commercial settings', link: '/app/practice/commercial-settings' },
  STAFF_GRADES: { label: 'Grade of an Engagement Partner', why: 'Only a person with this grade can lead an engagement and sign its report.', where: 'An administrator records it under Staff grades in Users & Access', link: '/app/administration/users' },
  STATEMENT_LINES: { label: 'Lines of the financial statements', why: 'The accounts of every client are mapped to them.', where: 'A manager or Partner prepares them and somebody else approves', link: '/app/accounting/statement-lines' },
  QUALITY_PARTNER: { label: 'Quality Partner', why: 'No audit report can be signed without one.', where: 'An administrator gives a Partner this right in Users & Access', link: '/app/administration/users' },
  SECOND_PARTNER: { label: 'Second Partner', why: 'Another Partner names the Engagement Partner and reviews what the first one prepared.', where: 'An administrator adds the person in Users & Access', link: '/app/administration/users' },
  SECOND_ADMINISTRATOR: { label: 'Second administrator', why: 'Nobody confirms their own access rights in the quarterly review.', where: 'An administrator adds the person in Users & Access', link: '/app/administration/users' },
  CERTIFICATE_AUTHORITY: { label: 'Accepted certificate provider', why: 'Reports are signed with certificates of accepted providers only.', where: 'A Partner records it under Commercial settings', link: '/app/practice/commercial-settings' },
  REPORT_SIGNER: { label: 'Partner with a confirmed signing certificate', why: 'Until then the signed paper original is the legal copy.', where: 'A Partner records it under Commercial settings', link: '/app/practice/commercial-settings' },
  FINANCE_PROFILE: { label: 'Approved firm finance profile', why: 'Invoices cannot be posted without it.', where: 'Finance records and approves it', link: '/app/finance/invoices' },
  INVOICE_SETTINGS: { label: 'Confirmed VAT rate and ledger accounts', why: 'Invoices and income are booked with them.', where: 'Finance records them and a Partner confirms', link: '/app/finance/invoice-accounting' },
  MICROSOFT_365: { label: 'Microsoft 365 connection', why: 'Files are stored in SharePoint through it.', where: 'An administrator connects the tenant while the operator has opened setup', link: '/app/administration/microsoft365/tenant-connection' },
  EMAIL: { label: 'Outgoing e-mail', why: 'Letters, reminders and sign-in links are not sent while it is off.', where: 'The operator switches it on, on the server', link: null },
} as const;
type Code = keyof typeof ITEMS;
export const firmSetup = obj({ items: arr(obj({ code: oneOf<Code>(...Object.keys(ITEMS) as Code[]), done: bool }), 40) });

/** What the firm still has to fill in, with the place for each item (docs/parity D-P81). */
@Component({
  selector: 'audit-firm-setup',
  imports: [RouterLink, ...SHARED],
  styles: `
    ul { display: grid; gap: .75rem; padding-inline-start: 1.25rem; }
    p, li { overflow-wrap: anywhere; }
  `,
  template: `
    <h2 id="firm-setup-title">Firm setup</h2>
    <audit-state [loading]="state.loading()" [error]="state.error()" label="firm setup" />
    @if (state.data()) {
      @if (open().length) {
        <p>{{ done().length }} of {{ done().length + open().length }} items are ready. Still open:</p>
        <ul>
          @for (item of open(); track item.label) {
            <li><strong>{{ item.label }}.</strong> {{ item.why }}<br />
              @if (item.link) { <a [routerLink]="item.link">{{ item.where }}</a> } @else { {{ item.where }} }</li>
          }
        </ul>
      } @else { <p role="status">Everything the firm has to fill in is ready.</p> }
      @if (done().length) { <p>Ready: {{ doneText() }}.</p> }
    }
  `,
})
export class FirmSetup {
  protected readonly state = inject(Api).resource(() => '/api/ui/settings/firm-setup', firmSetup, 'Only firm-wide Partners and administrators read the firm setup.');
  private readonly items = computed(() => (this.state.data()?.items ?? []).map(({ code, done }) => ({ ...ITEMS[code], done })));
  protected readonly open = computed(() => this.items().filter(item => !item.done));
  protected readonly done = computed(() => this.items().filter(item => item.done));
  protected readonly doneText = computed(() => this.done().map(item => item.label).join('; '));
}
