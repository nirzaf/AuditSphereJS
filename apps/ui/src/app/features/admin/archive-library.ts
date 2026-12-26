import { Component, computed, inject, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api, CommandState } from '../../core/api';
import { DecodeError, type Decoder, bool, guid, instant, nullable, obj, oneOf, str } from '../../core/decode';
import { SHARED } from '../../core/ui';

const revision: Decoder<string> = (value, path) => {
  const text = str(18)(value, path);
  if (!/^[1-9][0-9]*$/.test(text)) throw new DecodeError(`${path}: expected a positive revision`);
  return text;
};
const URL = '/api/ui/administration/microsoft365/archive-library';
export const archiveLibrary = obj({
  connected: bool, checkConfigured: bool,
  library: nullable(obj({ id: guid, revision, siteUrl: str(2048), siteId: str(500), driveId: str(500), rootFolderId: str(500), savedAt: instant, savedBy: str(500) })),
  check: nullable(obj({ state: oneOf('PASSED', 'RUNNING', 'NOT_PASSED'), at: instant, by: str(500), message: nullable(str(500)) })),
});
const FIELDS = [
  { key: 'siteUrl', label: 'Address of the SharePoint site', type: 'url' }, { key: 'siteId', label: 'Site ID', type: 'text' },
  { key: 'driveId', label: 'Library ID (drive ID)', type: 'text' }, { key: 'rootFolderId', label: 'Folder ID in this library', type: 'text' },
] as const;

/** Administrators enter the library for copies of closed archives and let AuditSphere check it with Microsoft. */
@Component({
  selector: 'audit-archive-library',
  imports: [FormsModule, MatButtonModule, RouterLink, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .75rem; }
    input:not([type=checkbox]) { display: block; width: 100%; box-sizing: border-box; }
    .confirmed { display: flex; align-items: flex-start; gap: .5rem; }
    .actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    dd { overflow-wrap: anywhere; }
  `,
  template: `
    <section class="panel" aria-labelledby="archive-library-title">
      <h2 id="archive-library-title">Archive library</h2>
      <audit-state [loading]="state.loading()" [error]="state.error()" label="archive library" />
      <audit-command-message [message]="command.message()" [failed]="command.failed()" />
      @if (state.data(); as s) {
        @if (s.library; as now) {
          <dl>
            <dt>Site</dt><dd>{{ now.siteUrl }}</dd>
            <dt>Site ID</dt><dd>{{ now.siteId }}</dd>
            <dt>Library ID</dt><dd>{{ now.driveId }}</dd>
            <dt>Folder ID</dt><dd>{{ now.rootFolderId }}</dd>
            <dt>Entered</dt><dd>{{ now.savedBy }}, {{ now.savedAt | dohaTime }}</dd>
            <dt>Last check</dt>
            <dd>@if (s.check; as check) { {{ result(check.state) }}, {{ check.by }}, {{ check.at | dohaTime }} } @else { Not checked yet }</dd>
          </dl>
          @if (!command.message() && s.check?.message; as why) { <p>{{ why }}</p> }
        } @else { <p>No archive library is entered yet. It stands beside the library for the daily work and does not change it.</p> }
        @if (!s.connected) {
          <p>Microsoft 365 is not connected yet. Connect the tenant under <a routerLink="/app/administration/microsoft365/tenant-connection">Microsoft 365</a> first.</p>
        } @else if (!s.checkConfigured) {
          <p>The check is not set up on the server yet. The operator names an unrelated SharePoint site there, which Microsoft must refuse to AuditSphere.</p>
        }
        @if (editing()) {
          <form (submit)="$event.preventDefault(); save()">
            @for (field of fields; track field.key) {
              <label [for]="'archive-' + field.key">{{ field.label }}
                <input [id]="'archive-' + field.key" [name]="field.key" [type]="field.type" maxlength="2000" autocomplete="off" [ngModel]="values()[field.key]"
                  (ngModelChange)="change(field.key, $event)" [disabled]="command.busy()" /></label>
            }
            <label class="confirmed" for="archive-separate"><input id="archive-separate" type="checkbox" name="separate" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" [disabled]="command.busy()" />
              <span>This library is only for copies of closed archives, and I compared the IDs with SharePoint.</span></label>
            @if (s.library) { <p>Another library needs its own check, and every client needs its destination again.</p> }
            <div class="actions">
              <button matButton="filled" type="submit" [disabled]="!ready() || command.busy()">Save library</button>
              @if (s.library) { <button matButton type="button" [disabled]="command.busy()" (click)="open.set(false)">Cancel</button> }
            </div>
          </form>
        } @else {
          <p>The check reads the site, the library and the folder at Microsoft and changes nothing there. Its result counts for 24 hours.</p>
          <div class="actions">
            <button matButton="filled" type="button" [disabled]="command.busy() || !s.connected || !s.checkConfigured || s.check?.state === 'RUNNING'" (click)="check()">Check the library</button>
            <button matButton="outlined" type="button" [disabled]="command.busy()" (click)="open.set(true)">Enter another library</button>
          </div>
        }
      }
    </section>`,
})
export class ArchiveLibrary {
  readonly changed = output<void>();
  readonly state = inject(Api).resource(() => URL, archiveLibrary, 'Current firm-wide Administrator access is required.');
  readonly command = new CommandState(inject(Api));
  readonly fields = FIELDS;
  /** The form is open for a first library, or after "Enter another library". */
  readonly open = linkedSignal({ source: () => this.state.data()?.library?.id, computation: () => false });
  readonly editing = computed(() => !this.state.data()?.library || this.open());
  readonly values = linkedSignal({ source: () => ({ library: this.state.data()?.library, open: this.open() }),
    computation: ({ library }) => ({ siteUrl: library?.siteUrl ?? '', siteId: library?.siteId ?? '', driveId: library?.driveId ?? '', rootFolderId: library?.rootFolderId ?? '' }) });
  /** Another value needs another look. */
  readonly reviewed = linkedSignal({ source: this.values, computation: () => false });
  readonly ready = computed(() => FIELDS.every(field => this.values()[field.key].trim()) && this.reviewed());

  result(state: 'PASSED' | 'RUNNING' | 'NOT_PASSED'): string { return { PASSED: 'Passed', RUNNING: 'Still running', NOT_PASSED: 'Not passed' }[state]; }
  change(key: typeof FIELDS[number]['key'], value: string): void { this.values.update(now => ({ ...now, [key]: value })); }

  async save(): Promise<void> {
    if (!this.ready()) return;
    await this.send('save', { expectedRevision: this.state.data()?.library?.revision ?? '0', ...this.values(), reviewed: true }, 'The archive library is saved. Check it now.');
  }
  async check(): Promise<void> {
    const library = this.state.data()?.library;
    if (library) await this.send('check', { libraryId: library.id, reviewed: true }, 'The check passed. The library can be chosen for the clients.');
  }
  private async send(path: string, body: object, success: string): Promise<void> {
    if (this.command.busy()) return;
    this.command.uncertain.set(false);
    const done = await this.command.run(`${URL}/${path}`, body, success);
    this.reviewed.set(false);
    // A refused entry stays in the form. A refused check is stored, and an unknown outcome is read again.
    if (!done && path === 'save' && !this.command.uncertain()) return;
    this.state.reload();
    this.changed.emit();
  }
}
