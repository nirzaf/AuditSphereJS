import { expect, test } from 'bun:test';
import { coversOutstandingCases, holdingNoticeDigest, verifiedHoldingNotice } from '../src/modules/reporting/holding-letter.js';

test('holding letters cover the same cases in any order, never a changed or malformed list', () => {
  const current = ['first', 'second'];
  expect(coversOutstandingCases(['second', 'first'], current)).toBe(true);
  for (const prior of [null, {}, ['first'], ['first', 'third'], ['first', 'first'], [...current, 'third']]) {
    expect(coversOutstandingCases(prior, current)).toBe(false);
  }
});

test('management copies verify the recorded order and digest before comparing the full current set', () => {
  const ids = ['second', 'first'];
  const notice = { confirmationCaseIds: ids, outstandingCount: 2,
    contentSha256: '6649ac69577ef8a46d3064593e1c193bcbeab41336be6e9cac8f734e2fac16a8' };
  const current = { confirmationListTruncated: false, outstandingConfirmationIds: ['first', 'second'] };
  expect(holdingNoticeDigest('engagement', ids)).toBe(notice.contentSha256);
  expect(verifiedHoldingNotice('engagement', notice, current)).toBe(true);
  expect(verifiedHoldingNotice('other', notice, current)).toBe(false);
  expect(verifiedHoldingNotice('engagement', notice, { ...current, confirmationListTruncated: true })).toBe(false);
  expect(verifiedHoldingNotice('engagement', notice, { ...current, outstandingConfirmationIds: ['first', 'other'] })).toBe(false);
  for (const change of [{ outstandingCount: 1 }, { contentSha256: '0'.repeat(64) },
    { confirmationCaseIds: ['first', 'second'] }, { confirmationCaseIds: null }]) {
    expect(verifiedHoldingNotice('engagement', { ...notice, ...change }, current)).toBe(false);
  }
});
