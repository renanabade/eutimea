// src/features/tasks/composer.ts — a máquina de estado de "o que está aberto" no quadro de Tarefas.
import type { TaskPriority, TaskSubtask } from "./details";
import type { TaskRecurrenceFrequency } from "@shared/taskRecurrence";
//
// Por que isto existe como módulo PURO (mesmo pacto de ./when.ts): o bug de 2026-08-17 não era de
// renderização, era de estado. Criar e editar dividiam um `editing: null | "new" | string`, e um
// efeito ligava "quadro vazio" a "new" — ao gravar a PRIMEIRA tarefa, "new" voltava no intervalo
// entre gravar e o item chegar do servidor, e o quadro montava com a folha de cadastro aberta e
// vazia por cima da lista. A leitura do usuário foi: "cadastrei e o modal não sai, e não vejo
// minhas tarefas".
//
// Separado assim, a regra fica testável sem navegador (tests/tasksComposer.test.ts) e o estado
// impossível deixa de ser expressável: são DOIS campos, e o redutor nunca abre os dois juntos.
//
// O que NÃO mora aqui: nada que fale com o servidor. O redutor decide o que fica aberto e o que
// sobra no rascunho; quem grava é o TasksBoard.

/** O rascunho da tarefa em escrita ou edição. Campos vazios = "não informado" (tudo opcional menos o título). */
export interface Draft {
  title: string;
  section: string;
  tone: string;
  note: string;
  date: string;
  /** Prazo 'YYYY-MM-DD' ou "": separado de `date` (quando fazer). Chegando, a tarefa entra no Hoje. */
  deadline: string;
  /** "HH:MM" on the task's day, or "": with a time, the phone reminds at it. Needs a date. */
  time: string;
  assignee: string;
  priority: TaskPriority | "";
  subtasks: TaskSubtask[];
  recurrence: TaskRecurrenceFrequency | "";
  /** A cada quantos períodos (1–365). */
  recurrenceInterval: number;
  /** Semanal: dias da semana (0 = domingo); vazio = o dia da data inicial. */
  recurrenceDays: number[];
  /** Última data da série, ou "". */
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
 * As duas superfícies do quadro, separadas de propósito:
 * - `composing` é a linha que se abre no PÉ da lista (criar), com o quadro vivo acima;
 * - `editingId` é a folha (editar), e guarda um id de tarefa REAL — não existe mais um "new".
 */
export interface ComposerState {
  composing: boolean;
  /** Coluna onde a criação foi iniciada. Não muda quando "Detalhes" altera a seção do rascunho. */
  composeGroup: string | null;
  editingId: string | null;
  draft: Draft;
  switchTarget: SwitchTarget | null;
}

export type ComposerEvent =
  /** abrir a linha de escrever. `section` vem do filtro atual: a tarefa nasce onde você está olhando. */
  | { type: "compose"; section: string }
  /** abrir a folha de edição de uma tarefa existente, com o rascunho já preenchido. */
  | { type: "edit"; id: string; draft: Draft }
  /** o formulário mexeu num campo. */
  | { type: "draft"; draft: Draft }
  /** seção escolhida (ou recém-criada) — evento próprio porque nasce fora do formulário. */
  | { type: "section"; section: string }
  | { type: "switch"; target: SwitchTarget }
  | { type: "keep-editing" }
  | { type: "discard-switch" }
  /** gravou uma tarefa NOVA. `keepOpen` = o gesto foi Enter ("e a próxima"), não o botão. */
  | { type: "created"; keepOpen: boolean }
  /** gravou a edição de uma tarefa existente. Não existe "próxima" ao editar. */
  | { type: "saved" }
  /** fechar sem gravar: Cancelar, Esc, ou trocar de visão/seção com algo aberto. */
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
      // abrir uma fecha a outra: as duas superfícies nunca convivem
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
      // Enter mantém a linha aberta pra próxima, e SEÇÃO e DATA ficam — é o caso de despejar
      // várias do mesmo dia. Título, tom, nota e responsável zeram: são de cada tarefa.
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

/** O que vai para payload.recurrence a partir do rascunho (shared/taskRecurrence.ts). */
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
