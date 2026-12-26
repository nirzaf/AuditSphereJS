import { Component, computed, inject, linkedSignal, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, CommandState } from '../../core/api';
import { arr, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SHARED } from '../../core/ui';
import { ArchiveLibrary } from './archive-library';

export const archiveDestinations = obj({
  resources: arr(obj({ id: guid, displayUrl: str(2048), tenantId: guid, siteId: str(500), driveId: str(500), rootFolderId: str(500), activatedAt: instant, blocker: nullable(str(500)) }), 100),
  groups: arr(obj({ groupObjectId: guid, tenantId: guid, displayName: str(200) }), 500),
  clients: arr(obj({ id: guid, name: str(2000) }), 2000),
  targets: arr(obj({ clientId: guid, revision: nat, displayUrl: nullable(str(2048)), staffGroupId: str(200), chosenBy: str(500), chosenAt: instant, blocker: nullable(str(500)) }), 2000),
});

/** Administrators enter and check the archive library and choose, per client, the second SharePoint library for copies of closed archives. */
@Component({
  selector: 'audit-second-archive',
  imports: [ArchiveLibrary, FormsModule, MatButtonModule, RouterLink, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .75rem; }
    form > button { justify-self: start; }
    select { display: block; width: 100%; max-width: 100%; }
    .confirmed { display: flex; align-items: flex-start; gap: .5rem; }
    dd, td { overflow-wrap: anywhere; }
  `,
  template: `
    <a routerLink="/app/administration/microsoft365/tenant-connection">← Back to Microsoft 365</a>
    <audit-page-header title="Second SharePoint archive" eyebrow="Administration"
      description="Enter the separate library for copies of closed archives, let it be checked, and choose it for each client." />
    <section class="panel" aria-labelledby="archive-how">
      <h2 id="archive-how">How the copy is made</h2>
      <p>AuditSphere writes the exact list of files with their checksums. It does not upload them. Somebody with access copies the files to the library and compares them with the list.
        The list is on the page of the archive, after a second person reviewed it.</p>
    </section>
    <button matButton="outlined" type="button" [disabled]="state.loading()" (click)="refresh()">Refresh</button>
    <audit-archive-library (changed)="state.reload()" />
    <audit-state [loading]="state.loading()" [error]="state.error()" label="archive destinations" />
    <audit-command-message [message]="command.message()" [failed]="command.failed()" />
    @if (state.data(); as s) {
      <section class="panel" aria-labelledby="archive-choose">
        <h2 id="archive-choose">Choose a destination</h2>
        @if (!s.resources.length) {
          <p>No archive library passed a check yet. Enter it above and check it.</p>
        } @else {
          @for (row of blocked(); track row.id) { <p>{{ row.displayUrl }} cannot be chosen now. {{ row.blocker }}</p> }
          @if (usable().length) {
            <form (submit)="$event.preventDefault(); choose()">
              <label for="archive-client">Client
                <select id="archive-client" name="client" [ngModel]="client()" (ngModelChange)="client.set($event)" [disabled]="command.busy()">
                  <option value="">Choose a client</option>
                  @for (row of s.clients; track row.id) { <option [value]="row.id">{{ row.name }}</option> }
                </select></label>
              @if (current(); as now) { <p>Present destination: {{ now.displayUrl ?? 'a library that is not known any more' }}, chosen by {{ now.chosenBy }} on {{ now.chosenAt | dohaTime }}. A new choice replaces it for later copies.</p> }
              <label for="archive-library">Library
                <select id="archive-library" name="library" [ngModel]="library()" (ngModelChange)="library.set($event)" [disabled]="command.busy()">
                  <option value="">Choose a library</option>
                  @for (row of usable(); track row.id) { <option [value]="row.id">{{ row.displayUrl }}</option> }
                </select></label>
              <label for="archive-group">Staff group that may read the copies
                <select id="archive-group" name="group" [ngModel]="group()" (ngModelChange)="group.set($event)" [disabled]="command.busy()">
                  <option value="">Choose a group</option>
                  @for (row of groups(); track row.groupObjectId) { <option [value]="row.groupObjectId">{{ row.displayName }}</option> }
                </select></label>
              @if (library() && !groups().length) { <p>No staff group of this tenant is allowed yet. Add one under <a routerLink="/app/administration/users">Users &amp; Access</a>.</p> }
              <label class="confirmed" for="archive-reviewed"><input id="archive-reviewed" type="checkbox" name="reviewed" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" [disabled]="command.busy()" />
                <span>The library is separate from the daily files, and only this group may read it.</span></label>
              <button matButton="filled" type="submit" [disabled]="!ready() || command.busy()">Save destination</button>
            </form>
          }
        }
      </section>
      <section class="panel" aria-labelledby="archive-list">
        <h2 id="archive-list">Destinations of the clients</h2>
        <div class="table-scroll"><table>
          <thead><tr><th scope="col">Client</th><th scope="col">Library</th><th scope="col">Staff group</th><th scope="col">Chosen</th><th scope="col">State</th></tr></thead>
          <tbody>
            @for (row of rows(); track row.clientId) {
              <tr><th scope="row">{{ row.client }}</th><td>{{ row.displayUrl ?? 'Not known any more' }}</td><td>{{ row.group }}</td>
                <td>{{ row.chosenBy }}, {{ row.chosenAt | dohaTime }}</td><td>{{ row.blocker ?? 'Ready' }}</td></tr>
            } @empty { <tr><td colspan="5">No client has a destination yet.</td></tr> }
          </tbody>
        </table></div>
      </section>
    }`,
})
export class SecondArchive {
  readonly state = inject(Api).resource(() => '/api/ui/records/archive-copy-targets', archiveDestinations, 'Current firm-wide Administrator access is required.');
  readonly command = new CommandState(inject(Api));
  private readonly entered = viewChild.required(ArchiveLibrary);
  readonly client = signal('');
  readonly library = signal('');
  readonly usable = computed(() => this.state.data()?.resources.filter(row => !row.blocker) ?? []);
  readonly blocked = computed(() => this.state.data()?.resources.filter(row => row.blocker) ?? []);
  private readonly resource = computed(() => this.usable().find(row => row.id === this.library()));
  readonly groups = computed(() => this.state.data()?.groups.filter(row => row.tenantId === this.resource()?.tenantId) ?? []);
  readonly current = computed(() => this.state.data()?.targets.find(row => row.clientId === this.client()));
  readonly group = linkedSignal({ source: this.library, computation: () => '' });
  /** Another choice needs another look. */
  readonly reviewed = linkedSignal({ source: () => [this.client(), this.library(), this.group()].join(), computation: () => false });
  readonly ready = computed(() => !!this.client() && !!this.resource() && this.groups().some(row => row.groupObjectId === this.group()) && this.reviewed());
  readonly rows = computed(() => {
    const s = this.state.data();
    return s?.targets.map(row => ({ ...row, client: s.clients.find(item => item.id === row.clientId)?.name ?? row.clientId,
      group: s.groups.find(item => item.groupObjectId === row.staffGroupId)?.displayName ?? 'A group that is not allowed any more' })).sort((a, b) => a.client.localeCompare(b.client)) ?? [];
  });

  refresh(): void { this.entered().state.reload(); this.state.reload(); }

  async choose(): Promise<void> {
    const target = this.resource();
    if (!target || !this.ready() || this.command.busy()) return;
    this.command.uncertain.set(false);
    await this.command.run('/api/ui/records/archive-copy-targets', { clientId: this.client(), tenantId: target.tenantId, siteId: target.siteId, driveId: target.driveId,
      libraryRootItemId: target.rootFolderId, staffGroupId: this.group(), reviewed: true }, 'The destination is saved.', () => { this.client.set(''); this.library.set(''); });
    // After an unknown outcome the list shows whether the choice arrived.
    this.reviewed.set(false);
    this.state.reload();
  }
}
