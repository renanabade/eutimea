// src/features/tasks/composer.ts: the state machine of "what is open" on the Tasks board.
import type { TaskPriority, TaskSubtask } from "./details";
import type { TaskRecurrenceFrequency } from "@shared/taskRecurrence";
// Why this exists as a PURE module (same pact as ./when.ts): the 2026-08-17 bug was not one of rendering, it was
// one of state. Creating and editing shared an `editing: null | "new" | string`, and an effect tied "empty board"
// to "new": on saving the FIRST task, "new" came back in the gap between saving and the item arriving from the
// server, and the board mounted with the entry sheet open and empty over the list. The user read it as: "I added
// it, the modal won't go away and I can't see my tasks".
//
// Separated like this, the rule becomes testable without a browser (tests/tasksComposer.test.ts) and the impossible
// state can no longer be expressed: there are TWO fields, and the reducer never opens both together.
//
// What does NOT live here: nothing that talks to the server. The reducer decides what stays open and what remains
// in the draft; TasksBoard does the writing.

/** The draft of the task being written or edited. Empty fields = "not given" (all optional except the title). */
export interface Draft {
  title: string;
  section: string;
  tone: string;
  note: string;
  date: string;
  /** Due date 'YYYY-MM-DD' or "": separate from `date` (when to do). When it arrives, the task enters Today. */
  deadline: string;
  /** "HH:MM" on the task's day, or "": with a time, the phone reminds at it. Needs a date. */
  time: string;
  assignee: string;
  priority: TaskPriority | "";
  subtasks: TaskSubtask[];
  recurrence: TaskRecurrenceFrequency | "";
  /** Every how many periods (1–365). */
  recurrenceInterval: number;
  /** Weekly: weekdays (0 = Sunday); empty = the weekday of the start date. */
  recurrenceDays: number[];
  /** Last date of the series, or "". */
  recurrenceUntil: string;
}

export const EMPTY_DRAFT: Draft = {
  title: "",
  section: "",
  tone: "",
  note: "",
  date: "",
  deadline: "",
  time: "",
  assignee: "",
  priority: "",
  subtasks: [],
  recurrence: "",
  recurrenceInterval: 1,
  recurrenceDays: [],
  recurrenceUntil: "",
};

export type TaskFilter = "open" | "done" | "archived" | "trash";
export type SwitchTarget =
  | { type: "compose"; section: string }
  | { type: "filter"; filter: TaskFilter }
  | { type: "sectionFilter"; section: string };

/**
 * The two surfaces of the board, deliberately separate:
 * - `composing` is the row that opens at the FOOT of the list (create), with the live board above;
 * - `editingId` is the sheet (edit), and holds a REAL task id: there is no "new" anymore.
 */
export interface ComposerState {
  composing: boolean;
  /** Column where creation started. Does not change when "Details" changes the draft's section. */
  composeGroup: string | null;
  editingId: string | null;
  draft: Draft;
  switchTarget: SwitchTarget | null;
}

export type ComposerEvent =
  /** open the writing row. `section` comes from the current filter: the task is born where you are looking. */
  | { type: "compose"; section: string }
  /** open the edit sheet of an existing task, with the draft already filled. */
  | { type: "edit"; id: string; draft: Draft }
  /** the form changed a field. */
  | { type: "draft"; draft: Draft }
  /** section chosen (or just created): its own event because it is born outside the form. */
  | { type: "section"; section: string }
  | { type: "switch"; target: SwitchTarget }
  | { type: "keep-editing" }
  | { type: "discard-switch" }
  /** saved a NEW task. `keepOpen` = the gesture was Enter ("and the next"), not the button. */
  | { type: "created"; keepOpen: boolean }
  /** saved the edit of an existing task. There is no "next" when editing. */
  | { type: "saved" }
  /** close without saving: Cancel, Esc, or switching view/section with something open. */
  | { type: "close" };

export function closedState(): ComposerState {
  return { composing: false, composeGroup: null, editingId: null, draft: EMPTY_DRAFT, switchTarget: null };
}

export function needsSwitchConfirmation(state: ComposerState, target: SwitchTarget): boolean {
  return (
    state.composing &&
    (target.type !== "compose" || state.composeGroup !== target.section) &&
    Object.entries(state.draft).some(
      ([key, value]) =>
        key !== "section" &&
        (typeof value === "string" ? value.trim() !== "" : Array.isArray(value) && value.length > 0),
    )
  );
}

function applySwitch(state: ComposerState, target: SwitchTarget): ComposerState {
  return target.type === "compose"
    ? composerReducer(state, { type: "compose", section: target.section })
    : closedState();
}

export function composerReducer(state: ComposerState, event: ComposerEvent): ComposerState {
  switch (event.type) {
    case "compose":
      // opening one closes the other: the two surfaces never coexist
      return {
        composing: true,
        composeGroup: event.section,
        editingId: null,
        draft: { ...EMPTY_DRAFT, section: event.section },
        switchTarget: null,
      };

    case "edit":
      return { composing: false, composeGroup: null, editingId: event.id, draft: event.draft, switchTarget: null };

    case "draft":
      return { ...state, draft: event.draft };

    case "section":
      return { ...state, draft: { ...state.draft, section: event.section } };

    case "switch":
      return needsSwitchConfirmation(state, event.target)
        ? { ...state, switchTarget: event.target }
        : applySwitch(state, event.target);

    case "keep-editing":
      return { ...state, switchTarget: null };

    case "discard-switch":
      return state.switchTarget ? applySwitch(state, state.switchTarget) : state;

    case "created":
      // Enter keeps the row open for the next one, and SECTION and DATE stay: it is the case of dumping several for
      // the same day. Title, tone, note and assignee reset: they belong to each task.
      if (event.keepOpen) {
        return {
          composing: true,
          composeGroup: state.composeGroup,
          editingId: null,
          draft: { ...EMPTY_DRAFT, section: state.draft.section, date: state.draft.date },
          switchTarget: null,
        };
      }
      return closedState();

    case "saved":
    case "close":
      return closedState();
  }
}

/** What goes into payload.recurrence from the draft (shared/taskRecurrence.ts). */
export function recurrenceFromDraft(draft: Draft): Record<string, unknown> | undefined {
  if (!draft.recurrence) return undefined;
  const interval = Math.min(365, Math.max(1, Math.round(draft.recurrenceInterval) || 1));
  return {
    frequency: draft.recurrence,
    interval,
    ...(draft.recurrence === "weekly" && draft.recurrenceDays.length
      ? { days: [...new Set(draft.recurrenceDays)].sort((a, b) => a - b) }
      : {}),
    ...(draft.recurrenceUntil ? { until: draft.recurrenceUntil } : {}),
  };
}
