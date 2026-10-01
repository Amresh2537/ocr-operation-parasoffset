export function nextAliasLearningState(previous, target, rowId) {
  if (!rowId) throw new Error("A source row ID is required to confirm an alias.");
  const sameTarget = String(previous?.target) === String(target);
  const confirmationRows = [...new Set([...(sameTarget ? previous.confirmationRows || [] : []), String(rowId)])];
  return { target, confirmationRows, active: confirmationRows.length >= 2 };
}
