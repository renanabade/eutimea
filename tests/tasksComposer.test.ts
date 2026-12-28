import { describe, expect, it } from "vitest";
import { closedState, composerReducer, EMPTY_DRAFT, type Draft } from "../src/features/tasks/composer";

const filled: Draft = {
  title: "[TAR] Rascunho importante",
  section: "principal",
  note: "Nota sintética",
  date: "2026-10-02",
  priority: "high",
  tone: "blue",
  assignee: "synthetic-member",
  subtasks: [{ id: "sub-1", title: "Conferir", done: false }],
  recurrence: "weekly",
};
const composing = (draft = filled) =>
  composerReducer(composerReducer(closedState(), { type: "compose", section: "principal" }), { type: "draft", draft });

describe("TAREFAS-006 · confirmar antes de perder o rascunho", () => {
  it.each(["open", "done", "archived", "trash"] as const)(
    "retém rascunho e destino do filtro %s até confirmação",
    (filter) => {
      const next = composerReducer(composing(), { type: "switch", target: { type: "filter", filter } });
      expect(next.draft).toEqual(filled);
      expect(next.composing).toBe(true);
      expect(next.composeGroup).toBe("principal");
      expect(next.switchTarget).toEqual({ type: "filter", filter });
    },
  );

  it.each(["", "study"])("retém o destino de seção %s sem mudar a seção do rascunho", (section) => {
    const next = composerReducer(composing(), { type: "switch", target: { type: "sectionFilter", section } });
    expect(next.draft).toEqual(filled);
    expect(next.switchTarget).toEqual({ type: "sectionFilter", section });
  });

  it("continuar preserva todos os campos e limpa o alvo anterior", () => {
    const waiting = composerReducer(composing(), { type: "switch", target: { type: "filter", filter: "trash" } });
    const next = composerReducer(waiting, { type: "keep-editing" });
    expect(next.draft).toEqual(filled);
    expect(next.switchTarget).toBeNull();
    expect(composerReducer(next, { type: "discard-switch" })).toEqual(next);
  });

  it("cliques rápidos substituem o alvo e descartar consome apenas o último", () => {
    let next = composerReducer(composing(), { type: "switch", target: { type: "sectionFilter", section: "study" } });
    next = composerReducer(next, { type: "switch", target: { type: "filter", filter: "done" } });
    expect(next.switchTarget).toEqual({ type: "filter", filter: "done" });
    next = composerReducer(next, { type: "discard-switch" });
    expect(next).toEqual(closedState());
    expect(composerReducer(next, { type: "discard-switch" })).toEqual(next);
  });

  it("rascunho vazio com seção inicial troca sem aviso", () => {
    const next = composerReducer(composing({ ...EMPTY_DRAFT, section: "principal", title: "  " }), {
      type: "switch",
      target: { type: "sectionFilter", section: "study" },
    });
    expect(next).toEqual(closedState());
  });

  it.each(["note", "date", "priority", "tone", "assignee", "subtasks", "recurrence"] as const)(
    "protege rascunho preenchido apenas em %s",
    (key) => {
      const draft = { ...EMPTY_DRAFT, section: "principal", [key]: filled[key] };
      const next = composerReducer(composing(draft), { type: "switch", target: { type: "filter", filter: "done" } });
      expect(next.draft).toEqual(draft);
      expect(next.switchTarget).toEqual({ type: "filter", filter: "done" });
    },
  );

  it("preserva a confirmação existente entre compositores", () => {
    const next = composerReducer(composing(), { type: "switch", target: { type: "compose", section: "study" } });
    expect(next.draft).toEqual(filled);
    const discarded = composerReducer(next, { type: "discard-switch" });
    expect(discarded.composing).toBe(true);
    expect(discarded.composeGroup).toBe("study");
    expect(discarded.draft).toEqual({ ...EMPTY_DRAFT, section: "study" });
    expect(discarded.switchTarget).toBeNull();
  });

  it.each([
    { type: "close" },
    { type: "created", keepOpen: false },
    { type: "created", keepOpen: true },
    { type: "saved" },
  ] as const)("$type limpa aviso e alvo sem alterar o contrato de fechamento/Enter", (event) => {
    const next = composerReducer(
      composerReducer(composing(), { type: "switch", target: { type: "filter", filter: "done" } }),
      event,
    );
    expect(next.switchTarget).toBeNull();
    if (event.type === "created" && event.keepOpen) {
      expect(next.composing).toBe(true);
      expect(next.draft).toEqual({ ...EMPTY_DRAFT, section: "principal", date: "2026-10-02" });
    } else expect(next).toEqual(closedState());
  });
});
