import { HttpException } from '@nestjs/common';
import { createCorrelationId, currentCorrelationId } from './correlation.js';

type CompletionStage = 'bundle' | 'release' | 'manual-freeze' | 'scheduled-freeze' | 'post-lock';

/** Record the failed operation without serializing error details, command bodies or actor data. */
export function completionFailure(stage: CompletionStage, error: unknown, correlationId?: string | null): never {
  if (!(error instanceof HttpException && error.getStatus() < 500)) {
    console.error(JSON.stringify({
      event: 'audit.completion_failed', owner: 'application-operations', stage,
      correlationId: createCorrelationId(currentCorrelationId() ?? correlationId),
      runbook: 'docs/runbooks/queue-monitor.md#release-and-freeze-failures',
    }));
  }
  throw error;
}
