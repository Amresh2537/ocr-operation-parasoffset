export function uniqueErpOptions(items, idField) {
  const seen = new Set();
  return (items || []).filter(item => {
    const id = String(item?.[idField] ?? '').trim();
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
