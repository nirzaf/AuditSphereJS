import { computed, Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { arr, date, guid, nullable, obj, str } from './decode';

const portalEngagements = arr(obj({ id: guid, clientName: str(2000), serviceRoute: nullable(str(200)), periodStart: nullable(date), periodEnd: nullable(date) }), 1000);
export type PortalEngagement = ReturnType<typeof portalEngagements>[number];

export interface Session {
  userId: string;
  firmId: string;
  generation: string;
  staff: boolean;
  displayName?: string;
  email?: string;
  microsoftAccount?: boolean;
  nativePortalAccount?: boolean;
  /** Clients only: the engagements open to them and the one the portal shows. None are left once only released documents remain. */
  engagements?: PortalEngagement[];
  engagementId?: string;
}
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly http = inject(HttpClient);
  readonly current = signal<Session | null>(null);
  readonly checked = signal(false);
  readonly invalidation = signal(0);
  /** The client portal is opening another engagement. Its start page reads nothing until that is settled. */
  readonly opening = signal(false);
  readonly staffScopeKey = computed(() => {
    const actor = this.current();
    return actor?.staff ? JSON.stringify([actor.userId, actor.firmId, actor.generation, this.invalidation()]) : null;
  });
  // Keep this tab bound to the principal family it opened with, including during logout retries.
  private readonly portal = /^(?:\/ui)?\/portal(?:\/|$)/.test(location.pathname);
  private logoutRequested = false;
  private pending?: Promise<boolean>;
  refresh(): Promise<boolean> {
    if (!this.pending)
      this.pending = this.read().finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
  /** A check that started earlier can still carry the previous state, so this one waits for it and asks again. */
  async recheck(): Promise<boolean> {
    await this.pending;
    return this.refresh();
  }
  private async read(): Promise<boolean> {
    if (this.logoutRequested) return false;
    const started = this.invalidation();
    try {
      const value = await firstValueFrom(
        this.http.get<unknown>(this.portal ? '/api/ui/portal/session' : '/api/ui/session').pipe(timeout(10000)),
      );
      if (!value || typeof value !== 'object') throw new Error('Invalid session');
      const s = value as Record<string, unknown>;
      if (
        !['userId', 'firmId', 'generation'].every((k) => typeof s[k] === 'string') ||
        typeof s['staff'] !== 'boolean'
      )
        throw new Error('Invalid session');
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuid.test(String(s['userId'])) || !uuid.test(String(s['firmId'])) || !/^[0-9]{1,19}$/.test(String(s['generation']))) throw new Error('Invalid session identity');
      // Older API deployments omit these additive presentation fields.
      for (const key of ['displayName', 'email']) {
        if (s[key] !== undefined && (typeof s[key] !== 'string' || (s[key] as string).length > 2000))
          throw new Error('Invalid account details');
      }
      if (s['nativePortalAccount'] !== undefined && (typeof s['nativePortalAccount'] !== 'boolean' || s['staff'] !== false))
        throw new Error('Invalid portal presentation capability');
      if (s['microsoftAccount'] !== undefined && typeof s['microsoftAccount'] !== 'boolean')
        throw new Error('Invalid account provider');
      if (s['engagements'] !== undefined) {
        const engagements = portalEngagements(s['engagements'], 'engagements');
        const shown = engagements.length ? engagements.some(engagement => engagement.id === s['engagementId']) : s['engagementId'] === undefined;
        if (s['staff'] || !shown) throw new Error('Invalid portal engagement');
      }
      if (started !== this.invalidation()) return false;
      const next = s as unknown as Session;
      const old = this.current();
      if (
        old &&
        (old.userId !== next.userId ||
          old.firmId !== next.firmId ||
          old.generation !== next.generation ||
          old.engagementId !== next.engagementId)
      )
        this.clear();
      if (
        !old ||
        old.userId !== next.userId ||
        old.firmId !== next.firmId ||
        old.generation !== next.generation ||
        old.staff !== next.staff ||
        old.displayName !== next.displayName || old.email !== next.email ||
        old.microsoftAccount !== next.microsoftAccount || old.nativePortalAccount !== next.nativePortalAccount ||
        old.engagementId !== next.engagementId || JSON.stringify(old.engagements) !== JSON.stringify(next.engagements)
      )
        this.current.set(next);
      return true;
    } catch {
      this.clear();
      return false;
    } finally {
      this.checked.set(true);
    }
  }
  async signOut(): Promise<void> {
    this.logoutRequested = true;
    this.clear();
    try {
      await firstValueFrom(this.http.post(this.portal ? '/api/v1/portal/auth/logout' : '/api/ui/sign-out', null).pipe(timeout(10000)));
    } finally {
      this.clear();
    }
  }
  clear(): void {
    this.current.set(null);
    this.invalidation.update((n) => n + 1);
  }
}
