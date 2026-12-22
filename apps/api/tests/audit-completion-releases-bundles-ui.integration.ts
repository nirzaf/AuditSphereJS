import { test } from 'node:test';
import { exerciseCompletion } from './audit-completion-release-fixture.js';

test('[AC-25] [AC-31] [AC-32] [AC-43] manager-review, completion workspace, holding letter, release candidate/checkpoint/issue, bundle download & portal ack',
  { timeout: 240_000 }, () => exerciseCompletion('release'));
