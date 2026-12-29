// One permutation for staff, every time row and undo/redo coordinates.
// Temporary scratch columns retain their original indexes.
export function moveColumn(length: number, from: number, to: number) {
  const order = Array.from({ length }, (_, i) => i);
  if ([from, to].every((i) => Number.isInteger(i) && i >= 0 && i < length)) {
    order.splice(to, 0, ...order.splice(from, 1));
  }
  return {
    apply: <T>(row: T[]) => [...order.map((i) => row[i]), ...row.slice(length)],
    index: (old: number) => (old >= length ? old : order.indexOf(old)),
  };
}
