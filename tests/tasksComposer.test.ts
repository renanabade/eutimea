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

describe("TAREFAS-006 · confirm before losing the draft", () => {
  it.each(["open", "done", "archived", "trash"] as const)(
    "keeps the draft and target of filter %s until confirmation",
    (filter) => {
      const next = composerReducer(composing(), { type: "switch", target: { type: "filter", filter } });
      expect(next.draft).toEqual(filled);
      expect(next.composing).toBe(true);
      expect(next.composeGroup).toBe("principal");
      expect(next.switchTarget).toEqual({ type: "filter", filter });
    },
  );

  it.each(["", "study"])("keeps the section target %s without changing the draft's section", (section) => {
    const next = composerReducer(composing(), { type: "switch", target: { type: "sectionFilter", section } });
    expect(next.draft).toEqual(filled);
    expect(next.switchTarget).toEqual({ type: "sectionFilter", section });
  });

  it("continuing preserves every field and clears the previous target", () => {
    const waiting = composerReducer(composing(), { type: "switch", target: { type: "filter", filter: "trash" } });
    const next = composerReducer(waiting, { type: "keep-editing" });
    expect(next.draft).toEqual(filled);
    expect(next.switchTarget).toBeNull();
    expect(composerReducer(next, { type: "discard-switch" })).toEqual(next);
  });

  it("rapid clicks replace the target and discarding consumes only the last one", () => {
    let next = composerReducer(composing(), { type: "switch", target: { type: "sectionFilter", section: "study" } });
    next = composerReducer(next, { type: "switch", target: { type: "filter", filter: "done" } });
    expect(next.switchTarget).toEqual({ type: "filter", filter: "done" });
    next = composerReducer(next, { type: "discard-switch" });
    expect(next).toEqual(closedState());
    expect(composerReducer(next, { type: "discard-switch" })).toEqual(next);
  });

  it("an empty draft with an initial section switches without warning", () => {
    const next = composerReducer(composing({ ...EMPTY_DRAFT, section: "principal", title: "  " }), {
      type: "switch",
      target: { type: "sectionFilter", section: "study" },
    });
    expect(next).toEqual(closedState());
  });

  it.each(["note", "date", "priority", "tone", "assignee", "subtasks", "recurrence"] as const)(
    "protects a draft filled in only in %s",
    (key) => {
      const draft = { ...EMPTY_DRAFT, section: "principal", [key]: filled[key] };
      const next = composerReducer(composing(draft), { type: "switch", target: { type: "filter", filter: "done" } });
      expect(next.draft).toEqual(draft);
      expect(next.switchTarget).toEqual({ type: "filter", filter: "done" });
    },
  );

  it("preserves the existing confirmation between composers", () => {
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
  ] as const)("$type clears the warning and target without changing the close/Enter contract", (event) => {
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
