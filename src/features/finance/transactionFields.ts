export function changedTransactionFields(
  original: object | null,
  next: Record<string, unknown>,
): Record<string, unknown> {
  if (!original) return next;
  const previous = original as Record<string, unknown>;
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== previous[key]));
}
