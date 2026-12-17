import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { decodeNativePublishedJournalQueue } from '../accounting/journal-management-contracts';

@Component({
  imports:[RouterLink,MatButtonModule,...SHARED],
  template:`<a routerLink="/portal">Back to client portal</a>
    <audit-page-header title="Published adjustment journals"
      description="Only exact drafts shared with your current portal membership are listed. Your disposition does not post or apply a journal." />
    <button matButton type="button" (click)="queue.reload()" [disabled]="queue.loading()">Refresh published journals</button>
    <audit-state [loading]="queue.loading()" [error]="queue.error()" label="my published journals" />
    @if(queue.data();as q) {
      <section class="panel" aria-label="Published journals for current portal membership">
        @for (j of q.items;track j.id) {
          <article><h2><a [routerLink]="['/portal/published-journals',j.id]">{{j.number}} · revision {{j.revision}}</a></h2>
            <p>{{j.purpose}} · {{j.currency}} <audit-status [value]="j.status" /></p>
          </article>
        } @empty { <p>No exact journal drafts shared with your current portal membership appear on this page.</p> }
        <nav aria-label="Published journal pages">
          <button matButton type="button" [disabled]="q.page===0||queue.loading()" (click)="page.set(q.page-1)">Previous journals</button>
          <span aria-live="polite">Page {{q.page+1}}</span>
          <button matButton type="button" [disabled]="!q.hasMore||q.page>=10000||queue.loading()" (click)="page.set(q.page+1)">Next journals</button>
        </nav>
      </section>
    }`,
})
export class NativePublishedJournalQueue {
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  readonly page=signal(0);
  private readonly scope=computed(()=>{
    const s=this.session.current();
    return s?.staff===false&&s.nativePortalAccount?JSON.stringify([s.userId,s.firmId,s.generation,this.session.invalidation()]):null;
  });
  readonly queue=this.api.resource(()=>this.scope()?'/api/ui/portal/accounting/journals?page='+this.page():null,(raw,path)=>{
    const result=decodeNativePublishedJournalQueue(raw,path);
    if(result.page!==this.page())throw new Error('Wrong journal page');
    return result;
  });
  constructor(){effect(()=>{this.scope();untracked(()=>{this.page.set(0);this.queue.reload();});});}
}
