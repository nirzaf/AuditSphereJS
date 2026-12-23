import { resolveClientRepository } from '../../platform/repository.js';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DOCUMENT_STORAGE } from '../../platform/document-storage.js';
import type { DocumentStorage } from '../../platform/document-storage.js';

export type UploadSweepOutcome = { key: string; previousStatus: string; outcome: 'CLEANED' | 'REVIEW_REQUIRED'; detail?: string };

/** Recovery of staged document uploads that nothing refers to. */
@Injectable()
export class UploadSweepService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorage,
  ) {}

  /**
   * Recycles unreferenced storage only after a grace period. CLEANING is a persisted lease, so
   * interrupted cleanup can be retried while finalization cannot attach the same object concurrently.
   * REFERENCED evidence is never selected. Graph deletes move verified staging files to the recycle bin.
   */
  async sweep(options: { olderThanMinutes?: number; limit?: number } = {}) {
    const olderThan = new Date(this.clock.now().getTime() - (options.olderThanMinutes ?? 60) * 60_000);
    const expiredSessions = await this.database.documentUploadSession.updateMany({
      where: { status: { in: ['INITIATED', 'STORED'] }, expiresAt: { lt: this.clock.now() }, createdAt: { lt: olderThan } },
      data: { status: 'EXPIRED', version: { increment: 1 } },
    });
    const candidates = await this.database.storedObject.findMany({
      where: { OR: [
        { status: { in: ['UPLOADING', 'PENDING', 'DUPLICATE'] }, createdAt: { lt: olderThan } },
        { status: 'CLEANING', OR: [{ cleanupStartedAt: null }, { cleanupStartedAt: { lt: olderThan } }] },
      ] },
      orderBy: { createdAt: 'asc' },
      take: options.limit ?? 100,
      include: { engagement: { select: { id: true, firmId: true, clientId: true } } },
    });
    const outcomes: UploadSweepOutcome[] = [];
    for (const candidate of candidates) {
      const claimedAt = this.clock.now();
      const claimed = await this.database.storedObject.updateMany({
        where: candidate.status === 'CLEANING'
          ? { id: candidate.id, status: 'CLEANING', cleanupStartedAt: candidate.cleanupStartedAt }
          : { id: candidate.id, status: candidate.status, createdAt: { lt: olderThan } },
        data: { status: 'CLEANING', cleanupStartedAt: claimedAt },
      });
      if (claimed.count !== 1) continue;
      try {
        const repository = this.storage.provider() === 'graph'
          ? await resolveClientRepository(this.database, candidate.engagement.firmId, candidate.engagement.clientId, 'evidence')
          : undefined;
        if (repository && !new RegExp(`^${candidate.engagement.id}/[0-9a-f-]{36}(?:\\.[a-z0-9]+)?$`, 'i').test(candidate.key)) throw new Error('Graph cleanup key is not an application-generated staging name');
        await this.storage.removeObject(candidate.reference ?? candidate.key, repository, candidate.sha256);
        await this.database.storedObject.updateMany({ where: { id: candidate.id, status: 'CLEANING', cleanupStartedAt: claimedAt }, data: { status: 'CLEANED', cleanupStartedAt: null, resolvedAt: this.clock.now() } });
        outcomes.push({ key: candidate.key, previousStatus: candidate.status, outcome: 'CLEANED' });
      } catch (error) {
        await this.database.storedObject.updateMany({
          where: { id: candidate.id, status: 'CLEANING', cleanupStartedAt: claimedAt },
          data: candidate.status === 'CLEANING'
            ? { cleanupStartedAt: this.clock.now() }
            : { status: candidate.status === 'UPLOADING' ? 'PENDING' : candidate.status, cleanupStartedAt: null },
        });
        outcomes.push({ key: candidate.key, previousStatus: candidate.status, outcome: 'REVIEW_REQUIRED', detail: error instanceof Error ? error.message : 'unknown error' });
      }
    }
    return {
      scanned: candidates.length,
      expiredSessions: expiredSessions.count,
      cleaned: outcomes.filter((outcome) => outcome.outcome === 'CLEANED').length,
      reviewRequired: outcomes.filter((outcome) => outcome.outcome === 'REVIEW_REQUIRED').length,
      outcomes,
    };
  }
}
