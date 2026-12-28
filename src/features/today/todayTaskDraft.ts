/** Local text of the quick entry. Its scope follows the identity and the routine, never the screen. */
export function todayTaskDraftKey(userId: string | null | undefined, scenarioId: string | null) {
  return `eut:today-task-draft:${userId ?? "anonymous"}:${scenarioId ?? "base"}`;
}
