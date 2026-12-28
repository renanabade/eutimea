import { describe, expect, it } from "vitest";
import { resetSubtasks, taskSubtasks } from "@/features/tasks/details";

describe("subtarefas ao concluir série", () => {
  it("limpa marcas pra próxima ocorrência nascer limpa", () => {
    const payload = {
      date: "2026-10-20",
      recurrence: { frequency: "daily", interval: 1 },
      subtasks: [
        { id: "a", title: "Aquecer", done: true },
        { id: "b", title: "Alongar", done: false },
      ],
    };
    const cleared = resetSubtasks(payload);
    expect(taskSubtasks(cleared).map((s) => s.done)).toEqual([false, false]);
    expect(cleared).not.toBe(payload);
  });

  it("não reescreve payload quando nada está marcado", () => {
    const payload = {
      subtasks: [{ id: "a", title: "Aquecer", done: false }],
    };
    expect(resetSubtasks(payload)).toBe(payload);
  });
});
