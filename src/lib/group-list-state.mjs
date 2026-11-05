export function compareErpGroups(left, right) {
  return Number(left.pending === 0) - Number(right.pending === 0)
    || (right.sourceAddedAt || 0) - (left.sourceAddedAt || 0)
    || (right.sourceModifiedAt || 0) - (left.sourceModifiedAt || 0)
    || (left.sourceFileId !== right.sourceFileId ? String(right.sourceFileId || '').localeCompare(String(left.sourceFileId || '')) : 0)
    || (left.firstPage || 0) - (right.firstPage || 0)
    || String(left.firstSourceRow || '').localeCompare(String(right.firstSourceRow || ''), undefined, { numeric: true })
    || (left.firstRowIndex || 0) - (right.firstRowIndex || 0)
    || left.key.localeCompare(right.key, undefined, { numeric: true });
}

// A refreshed PDF replaces only its own groups. Keep other loaded PDFs until
// their authoritative page arrives, so a save never collapses the whole list.
export function createGroupListRefresh(previous) {
  const retained = new Map(previous.map(group => [group.key, group]));
  const seen = new Map();
  return body => {
    const files = new Set(body.loadedFileIds || []);
    for (const [key, group] of retained) if (files.has(group.sourceFileId)) retained.delete(key);
    for (const group of body.groups) {
      retained.delete(group.key);
      if (group.pending > 0 || group.saved > 0) seen.set(group.key, group);
      else seen.delete(group.key);
    }
    const merged = body.nextCursor ? new Map([...retained, ...seen]) : seen;
    return [...merged.values()].filter(group => group.pending > 0 || group.saved > 0).sort((left, right) =>
      // Compatibility responses without source ordering retain server order.
      'sourceAddedAt' in left || 'sourceAddedAt' in right ? compareErpGroups(left, right) : Number(left.pending === 0) - Number(right.pending === 0));
  };
}

export function nextPendingGroup(previous, visible, selected, { preferUnfinished = false } = {}) {
  const current = visible.find(group => group.key === selected);
  const finishedNow = previous.find(group => group.key === selected)?.pending > 0 && current?.pending === 0;
  const unfinished = visible.filter(group => group.pending > 0);
  if (current && !unfinished.length) return selected;
  if (current && !finishedNow && !(preferUnfinished && !current.pending && unfinished.length)) return selected;
  const candidates = unfinished.length ? unfinished : visible;
  const keys = new Set(candidates.map(group => group.key));
  const index = previous.findIndex(group => group.key === selected);
  if (index >= 0) {
    for (let offset = index + 1; offset < previous.length; offset++) if (keys.has(previous[offset].key)) return previous[offset].key;
    for (let offset = index - 1; offset >= 0; offset--) if (keys.has(previous[offset].key)) return previous[offset].key;
  }
  return candidates[0]?.key || '';
}

export function captureGroupScroll(list, previous = [], next = []) {
  if (!list) return null;
  if (list.scrollTop === 0) return { scrollTop: 0 };
  const top = list.getBoundingClientRect().top;
  const anchor = [...list.querySelectorAll('[data-group-key]')].find(item => item.getBoundingClientRect().bottom > top);
  const key = anchor?.dataset.groupKey;
  const movedToCompleted = previous.find(group => group.key === key)?.pending > 0 && next.find(group => group.key === key)?.pending === 0;
  return { scrollTop: list.scrollTop, key: movedToCompleted ? undefined : key, offset: anchor ? anchor.getBoundingClientRect().top - top : 0 };
}

export function restoreGroupScroll(list, snapshot) {
  if (!list || !snapshot) return;
  const anchor = [...list.querySelectorAll('[data-group-key]')].find(item => item.dataset.groupKey === snapshot.key);
  if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top - snapshot.offset;
  else list.scrollTop = snapshot.scrollTop;
}
