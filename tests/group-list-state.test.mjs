import test from 'node:test';
import assert from 'node:assert/strict';
import { compareErpGroups, createGroupListRefresh, nextPendingGroup, captureGroupScroll, restoreGroupScroll } from '../src/lib/group-list-state.mjs';

const group = (key, sourceAddedAt, sourceFileId = key) => ({ key, sourceAddedAt, sourceFileId, pending: 1 });

test('all unfinished groups keep latest-PDF order, with completed groups retained below', () => {
  const groups = [
    { ...group('done-new', 800), pending: 0, saved: 2, status: 'Saved' },
    { ...group('old-pending', 100), status: 'Needs decision' },
    { ...group('saving-new', 600), status: 'Saving' },
    { ...group('new-pending', 400), status: 'Has issues' },
    { ...group('done-old', 300), pending: 0, saved: 1, status: 'Saved' },
  ];
  assert.deepEqual(groups.sort(compareErpGroups).map(item => item.key), ['saving-new', 'new-pending', 'old-pending', 'done-new', 'done-old']);
  const applyPage = createGroupListRefresh([groups[3]]);
  assert.deepEqual(applyPage({ groups: [groups[2]], nextCursor: 'older' }).map(item => item.key), ['old-pending', 'done-new']);
});

test('viewers at the top continue seeing pending/latest work when items arrive above', () => {
  const list = { scrollTop: 0, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0 }) };
  const snapshot = captureGroupScroll(list);
  list.scrollTop = 120;
  restoreGroupScroll(list, snapshot);
  assert.equal(list.scrollTop, 0);
});

test('initial paging prefers unfinished work but manual completed selection remains stable', () => {
  const done = { ...group('done', 500), pending: 0, saved: 1 };
  const pending = group('pending', 300);
  assert.equal(nextPendingGroup([done], [pending, done], 'done', { preferUnfinished: true }), 'pending');
  assert.equal(nextPendingGroup([done], [pending, done], 'done'), 'done');
  assert.equal(nextPendingGroup([pending], [done, { ...pending, pending: 0, saved: 1 }], 'pending'), 'pending');
});

test('finishing the visible anchor preserves scroll instead of following it to the completed section', () => {
  const list = { scrollTop: 250, getBoundingClientRect: () => ({ top: 0 }), querySelectorAll: () => [{ dataset: { groupKey: 'active' }, getBoundingClientRect: () => ({ top: -10, bottom: 70 }) }] };
  const snapshot = captureGroupScroll(list, [group('active', 500)], [{ ...group('active', 500), pending: 0, saved: 1 }]);
  list.scrollTop = 800;
  restoreGroupScroll(list, snapshot);
  assert.equal(list.scrollTop, 250);
});

test('refresh preserves unvisited PDFs and latest-first order until their authoritative page arrives', () => {
  const previous = [group('new', 300), group('middle', 200), group('old', 100)];
  const applyPage = createGroupListRefresh(previous);
  const partial = applyPage({ groups: [group('newer', 400), previous[0]], loadedFileIds: ['newer', 'new'], nextCursor: 'older' });
  assert.deepEqual(partial.map(item => item.key), ['newer', 'new', 'middle', 'old']);
  assert.equal(nextPendingGroup(previous, partial, 'middle'), 'middle');
  const completed = applyPage({ groups: [previous[2]], loadedFileIds: ['middle', 'old'], nextCursor: null });
  assert.deepEqual(completed.map(item => item.key), ['newer', 'new', 'old']);
  assert.equal(nextPendingGroup(partial, completed, 'middle'), 'old', 'Completion advances nearby instead of selecting the newest group');
});

test('last group completion selects the previous neighbour; unseen or obsolete groups disappear at final page', () => {
  const previous = [group('new', 300), group('middle', 200), group('old', 100)];
  assert.equal(nextPendingGroup(previous, previous.slice(0, 2), 'old'), 'middle');
  assert.equal(nextPendingGroup(previous, [], 'middle'), '');
  const applyPage = createGroupListRefresh(previous);
  assert.deepEqual(applyPage({ groups: [previous[0]], nextCursor: 'older' }).map(item => item.key), ['new', 'middle', 'old']);
  assert.deepEqual(applyPage({ groups: [], nextCursor: null }).map(item => item.key), ['new']);
});

test('scroll anchor stays at its viewport offset when new groups arrive above, without double-adjusting native anchoring', () => {
  let keys = Array.from({ length: 10 }, (_, index) => String(index));
  const list = { scrollTop: 250, getBoundingClientRect: () => ({ top: 20 }), querySelectorAll: () => keys.map((key, index) => ({
    dataset: { groupKey: key }, getBoundingClientRect: () => ({ top: 20 + index * 80 - list.scrollTop, bottom: 20 + (index + 1) * 80 - list.scrollTop }),
  })) };
  const snapshot = captureGroupScroll(list);
  assert.equal(snapshot.key, '3');
  keys.unshift('newest');
  restoreGroupScroll(list, snapshot);
  assert.equal(list.scrollTop, 330);
  restoreGroupScroll(list, snapshot);
  assert.equal(list.scrollTop, 330, 'Browser anchoring and layout restoration must not move the viewport twice');
  keys = keys.filter(key => key !== '3');
  list.scrollTop = 0;
  restoreGroupScroll(list, snapshot);
  assert.equal(list.scrollTop, 250, 'Removed anchor falls back to the prior scroll position');
});
