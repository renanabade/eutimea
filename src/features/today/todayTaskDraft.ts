/** Texto local do cadastro rápido. O escopo segue a identidade e a rotina, nunca a tela. */
export function todayTaskDraftKey(userId: string | null | undefined, scenarioId: string | null) {
  return `eut:today-task-draft:${userId ?? "anonymous"}:${scenarioId ?? "base"}`;
}
