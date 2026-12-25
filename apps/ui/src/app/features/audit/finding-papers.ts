import { Component, inject, input, linkedSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api, CommandState } from '../../core/api';
import { arr, bool, guid, instant, nat, obj, str } from '../../core/decode';
import { SHARED } from '../../core/ui';

const shape = obj({ findingId: guid, engagementId: guid, canLink: bool,
  papers: arr(obj({ procedureCode: str(32), title: str(500), revision: nat, currentRevision: nat, linkedBy: str(500), linkedAt: instant }), 5000),
  available: arr(obj({ procedureCode: str(32), title: str(500), revision: nat }), 5000) });

/** The working papers behind a finding, each with the version that was read. */
@Component({
  selector: 'audit-finding-papers',
  imports: [FormsModule, MatButtonModule, ...SHARED],
  styles: `select { max-width: 100%; }`,
  template: `
    <section class="panel" aria-labelledby="finding-papers-heading">
      <h2 id="finding-papers-heading">Working papers behind this finding</h2>
      <audit-state [loading]="state.loading()" [error]="state.error()" label="working papers" />
      @if (command.message()) { <p [attr.role]="command.failed() ? 'alert' : 'status'">{{ command.message() }}</p> }
      @if (state.data(); as s) {
        <ul>
          @for (paper of s.papers; track paper.procedureCode + ':' + paper.revision) {
            <li>{{ paper.procedureCode }} {{ paper.title }}, version {{ paper.revision }}, added by {{ paper.linkedBy }}.
              @if (paper.currentRevision !== paper.revision) { The paper is now at version {{ paper.currentRevision }}. }</li>
          } @empty { <li>No working paper is named yet.</li> }
        </ul>
        @if (s.canLink && s.available.length) {
          <p><label for="finding-paper">Working paper</label><br />
            <select id="finding-paper" [ngModel]="chosen()" (ngModelChange)="chosen.set($event)" [disabled]="command.busy()">
              <option value="">Choose a working paper</option>
              @for (paper of s.available; track paper.procedureCode) { <option [value]="paper.procedureCode">{{ paper.procedureCode }} {{ paper.title }} (version {{ paper.revision }})</option> }
            </select></p>
          <button matButton="outlined" type="button" [disabled]="!chosen() || command.busy()" (click)="add()">Add working paper</button>
        } @else if (s.canLink && !s.papers.length) { <p>A paper can be named here after its work is submitted.</p> }
      }
    </section>`,
})
export class FindingPapers {
  private readonly api = inject(Api);
  readonly findingId = input.required<string>();
  private readonly url = () => `/api/ui/findings/${this.findingId()}/papers`;
  readonly state = this.api.resource(this.url, shape);
  readonly command = new CommandState(this.api);
  readonly chosen = linkedSignal({ source: this.findingId, computation: () => '' });
  async add(): Promise<void> {
    const paper = this.state.data()?.available.find(row => row.procedureCode === this.chosen());
    if (!paper) return;
    // Adding the same version twice records it once, so an unknown outcome is answered by reading the list again.
    this.command.uncertain.set(false);
    await this.command.run(this.url(), { procedureCode: paper.procedureCode, revision: paper.revision, reviewed: true }, 'The working paper is named.', () => this.chosen.set(''));
    this.command.uncertain.set(false);
    this.state.reload();
  }
}
