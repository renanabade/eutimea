export type TaskPriority = "low" | "medium" | "high";

export interface TaskSubtask {
  id: string;
  title: string;
  done: boolean;
}

const PRIORITIES: readonly TaskPriority[] = ["low", "medium", "high"];

export function taskPriority(payload: Record<string, unknown> | undefined): TaskPriority | "" {
  const value = payload?.priority;
  return typeof value === "string" && PRIORITIES.includes(value as TaskPriority) ? (value as TaskPriority) : "";
}

export function taskSubtasks(payload: Record<string, unknown> | undefined): TaskSubtask[] {
  if (!Array.isArray(payload?.subtasks)) return [];
  return payload.subtasks.flatMap((raw, index) => {
    if (!raw || typeof raw !== "object") return [];
    const value = raw as Record<string, unknown>;
    const title = typeof value.title === "string" ? value.title.trim() : "";
    if (!title) return [];
    const id = typeof value.id === "string" && value.id ? value.id : `subtask-${index}`;
    return [{ id, title, done: value.done === true }];
  });
}

export function pendingSubtasks(payload: Record<string, unknown> | undefined): TaskSubtask[] {
  return taskSubtasks(payload).filter((subtask) => !subtask.done);
}

export function shouldWarnBeforeCompletion(
  payload: Record<string, unknown> | undefined,
  currentlyDone: boolean,
): boolean {
  return !currentlyDone && pendingSubtasks(payload).length > 0;
}

export function updateSubtask(payload: Record<string, unknown>, id: string, done: boolean): Record<string, unknown> {
  return {
    ...payload,
    subtasks: taskSubtasks(payload).map((subtask) => (subtask.id === id ? { ...subtask, done } : subtask)),
  };
}

/** Próxima ocorrência de uma série começa limpa: marca nenhuma subtarefa. */
export function resetSubtasks(payload: Record<string, unknown>): Record<string, unknown> {
  const subtasks = taskSubtasks(payload);
  if (subtasks.length === 0 || subtasks.every((subtask) => !subtask.done)) return payload;
  return {
    ...payload,
    subtasks: subtasks.map((subtask) => (subtask.done ? { ...subtask, done: false } : subtask)),
  };
}

export function makeSubtask(title: string): TaskSubtask {
  return { id: crypto.randomUUID(), title: title.trim(), done: false };
}
