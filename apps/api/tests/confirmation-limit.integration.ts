import { test } from 'node:test';
import { exerciseCompletion } from './audit-completion-release-fixture.js';

test('[M3-06] management review and holding notices at 2,000 and 2,001 confirmations',
  { timeout: 240_000 }, () => exerciseCompletion('confirmation-limit'));
