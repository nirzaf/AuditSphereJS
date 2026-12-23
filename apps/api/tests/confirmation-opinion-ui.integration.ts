import { test } from 'node:test';
import { exerciseCompletion } from './audit-completion-release-fixture.js';

test('[AC-23] [R23-D05] a missing critical reply blocks an unmodified opinion and allows only the modified opinion the Partner recorded, after quality review',
  { timeout: 240_000 }, () => exerciseCompletion('missing-critical-reply'));
