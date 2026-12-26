import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, instant, nat, nullable, obj, text } from '../../core/decode';
import { AccessReviewNotice } from './access-review';
import { AdministrationRuntime } from './runtime';
import { SHARED } from '../../core/ui';
export const adminOverview = obj({ tenantId: nullable(text), cards: arr(obj({ key: text, title: text, state: text, value: text, detail: text }), 50),
  progress: arr(obj({ key: text, title: text, state: text, detail: text, whyBlocked: nullable(text), requiredAction: nullable(text), requiredAuthority: nullable(text), lastVerification: nullable(instant) }), 50),
  capabilities: arr(obj({ capability: text, displayName: text, permission: text, enabled: bool, state: text, lastVerifiedAt: nullable(instant), stale: bool, diagnosticCode: text }), 50),
  sharePoint: obj({ siteUrl: nullable(text), siteId: nullable(text), driveId: nullable(text), rootFolderId: nullable(text), accessProfile: text,
    tenantAuthentication: text, applicationConsent: text, selectedSitePermission: text, libraryAccess: text, workspaceConfiguration: text, clientTemplate: text,
    readyClientWorkspaces: nat, blockedClientWorkspaces: nat, lastVerification: nullable(instant) }),
  mail: obj({ senderIdentity: text, transportState: text, permissionState: text, lastVerification: nullable(instant), lastFailure: nullable(text) }), securityWarnings: arr(text, 100),
  permissionMatrix: arr(obj({ capability: text, displayName: text, graphEndpoint: text, permission: text, permissionType: text, whyRequired: text, adminConsent: text, requiredEntraRole: text, optional: bool }), 50) });
const REASONS: Record<string, string> = {
  'capability-disabled': 'Switched off.', 'tenant-not-configured': 'No Microsoft 365 tenant is connected yet.', 'sign-in-configured': 'Set up.', 'not-verified': 'Not checked yet.',
  'mail-authorization-bound-evidence-required': 'Not checked yet. Send a test message.', 'selected-resource-verification-mismatch': 'The last check belongs to another setup. Check the site again.',
};
@Component({ selector: 'audit-administration', imports: [AccessReviewNotice, AdministrationRuntime, RouterLink, MatButtonModule, ...SHARED], template: `
  <audit-page-header title="Administration" description="People and their rights, the rules of the firm, and the connection to Microsoft 365." />
  <nav class="actions" aria-label="Administration sections"><a matButton="filled" routerLink="/app/administration/users">Users & Access</a>
    <a matButton routerLink="/app/administration/settings">Settings</a>
    <a matButton routerLink="/app/administration/access-review">Access review</a>
    <a matButton routerLink="/app/administration/oversight-access">Oversight access</a>
    <a matButton routerLink="/app/administration/practice-reporting">Practice reporting settings</a>
    <a matButton routerLink="/app/operations">Operations</a><a matButton routerLink="/app/administration/project-progress">Project progress</a>
    <a matButton routerLink="/app/administration/microsoft365/tenant-connection">Microsoft 365</a>
    <a matButton routerLink="/app/administration/microsoft365/second-archive">Second SharePoint archive</a>
    <a matButton routerLink="/app/administration/file-storage">File storage</a></nav>
  <audit-access-review-notice />
  <audit-state [loading]="ws.loading()" [error]="ws.error()" label="firm administration" />
  @if (ws.data(); as w) {
    @if (warnings().length) { <section class="panel"><h2>Needs attention</h2><ul>@for(warning of warnings(); track warning) { <li>{{ warning }}</li> }</ul></section> }
    <section class="panel"><h2>Setting up Microsoft 365</h2>
      <p>{{ done() }} of {{ w.progress.length }} steps are done. Staff sign-in, client folders and e-mail depend on them.</p>
      <ol>@for(s of w.progress; track s.key) { <li><strong>{{ s.title }}</strong> <audit-status [value]="s.state" /><p>{{ s.requiredAction ?? s.detail }}</p>
        @if(s.whyBlocked) { <p>Why blocked: {{ s.whyBlocked }}</p> } @if(s.lastVerification) { <p>Last checked {{ s.lastVerification | dohaTime }}</p> }</li> }</ol>
      <a matButton="outlined" routerLink="/app/administration/microsoft365/tenant-connection">Go on with the setup</a></section>
    <section class="panel" aria-labelledby="workspace-heading"><h2 id="workspace-heading">Client folders</h2>
      <dl class="facts"><dt>Ready</dt><dd>{{ w.sharePoint.readyClientWorkspaces }}</dd><dt>Need attention</dt><dd>{{ w.sharePoint.blockedClientWorkspaces }}</dd></dl>
      <p>The numbers come from the records here. They do not test SharePoint itself.</p>
      <a matButton routerLink="/app/administration/microsoft365/tenant-connection">Review client folders</a></section>
    <section class="panel"><h2>What Microsoft 365 is used for</h2><dl class="facts uses">@for(c of w.capabilities; track c.capability) { <dt>{{ c.displayName }}</dt>
      <dd><audit-status [value]="c.state" /> {{ explain(c.diagnosticCode) }}@if(c.lastVerifiedAt) { Checked {{ c.lastVerifiedAt | dohaTime }}. }@if(c.stale) { Check it again. }</dd> }</dl>
      <details><summary>Permissions in Microsoft Entra</summary>@for(p of w.permissionMatrix; track p.capability) { <details><summary>{{ p.displayName }} · {{ p.permission }} · {{ p.permissionType }}</summary><p>{{ p.graphEndpoint }}</p><p>{{ p.whyRequired }}</p><p>Administrator consent: {{ p.adminConsent }} · required role {{ p.requiredEntraRole }} · {{ p.optional ? 'Optional capability' : 'Required capability' }}</p></details> }</details>
      <details><summary>Selected SharePoint site and mailbox</summary>
        <dl class="facts"><dt>Site</dt><dd>{{ w.sharePoint.siteUrl ?? 'Not configured' }}</dd><dt>Tenant authentication</dt><dd>{{ w.sharePoint.tenantAuthentication | codeLabel }}</dd><dt>Application consent</dt><dd>{{ w.sharePoint.applicationConsent | codeLabel }}</dd>
          <dt>Selected site permission</dt><dd>{{ w.sharePoint.selectedSitePermission | codeLabel }}</dd><dt>Library access</dt><dd>{{ w.sharePoint.libraryAccess | codeLabel }}</dd><dt>Workspace configuration</dt><dd>{{ w.sharePoint.workspaceConfiguration | codeLabel }}</dd>
          <dt>Access profile</dt><dd>{{ w.sharePoint.accessProfile | codeLabel }}</dd><dt>Client template</dt><dd>{{ w.sharePoint.clientTemplate | codeLabel }}</dd>
          <dt>Mailbox</dt><dd>{{ w.mail.senderIdentity | codeLabel }} · {{ w.mail.transportState | codeLabel }}@if(w.mail.lastFailure) { · {{ w.mail.lastFailure }} }</dd></dl></details>
      <button matButton type="button" (click)="ws.reload()">Refresh</button></section>
  }
  <details class="panel"><summary>Technical state of this installation</summary><audit-administration-runtime /></details>
`, styles: `.uses dd { overflow-wrap: anywhere; } summary { min-height: 44px; display: flex; align-items: center; cursor: pointer; }` })
export class AdministrationOverview {
  private readonly api = inject(Api);
  readonly ws = this.api.resource(() => '/api/ui/administration/overview', adminOverview, 'Current firm-wide Administrator access is required.');
  protected readonly done = computed(() => this.ws.data()?.progress.filter(step => step.state === 'DONE').length ?? 0);
  /** The server writes "Sign-in: tenant-not-configured". */
  protected readonly warnings = computed(() => this.ws.data()?.securityWarnings.map(warning => {
    const at = warning.lastIndexOf(': ');
    return at < 0 ? this.explain(warning) : `${warning.slice(0, at)}: ${this.explain(warning.slice(at + 2))}`;
  }) ?? []);
  protected explain(code: string): string { return REASONS[code] ?? code; }
}
