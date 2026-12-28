// src/features/tasks/when.ts — o "quando" da tarefa: lógica PURA (sem React, sem i18n), pra ser
// testável fora do componente. O quadro guarda a data em `payload.date` ('YYYY-MM-DD', local) —
// campo OPCIONAL, aditivo, sem migration (mesma convenção do planner, cujos itens já usam
// payload.date). Sem data continua sendo o estado normal: o quadro é o lar do que não tem dia.
//
// POR QUE DATA (auditoria 2026-07-29): o norte declarado do produto é o Things 3, que se organiza
// por QUANDO (Hoje / Próximo / Algum dia). Sem data, o quadro só sabia responder "o que existe" —
// nunca "o que é de hoje" — e o espelho do Hoje era obrigado a despejar TODAS as tarefas abertas,
// cortando num teto arbitrário de 6. A data não é prazo nem cobrança: é o verbo que faltava pra
// TIRAR do hoje o que é de semana que vem. Nada de "atrasado há N dias", nada de vermelho: uma
// tarefa de ontem aparece hoje, com a data dita em voz baixa. Informação, nunca placar.

/** 'YYYY-MM-DD' (dia local). String vazia = sem data. */
export type IsoDay = string;

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDay(v: unknown): v is IsoDay {
  return typeof v === "string" && ISO_RE.test(v);
}

/** A data de uma tarefa a partir do payload (qualquer lixo → sem data). */
export function taskDate(payload: Record<string, unknown> | undefined): IsoDay {
  return payload && isIsoDay(payload.date) ? payload.date : "";
}

/** O prazo da tarefa (`payload.deadline`), separado do "quando fazer". Lixo → sem prazo. */
export function taskDeadline(payload: Record<string, unknown> | undefined): IsoDay {
  return payload && isIsoDay(payload.deadline) ? payload.deadline : "";
}

/** A hora da tarefa ("HH:MM") no dia dela, ou "". Só vale com data: sem dia não há quando lembrar. */
export function taskTime(payload: Record<string, unknown> | undefined): string {
  return payload &&
    isIsoDay(payload.date) &&
    typeof payload.time === "string" &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(payload.time)
    ? payload.time
    : "";
}

/** Soma dias a um ISO local, em UTC (imune a horário de verão). */
export function shiftIso(iso: IsoDay, days: number): IsoDay {
  if (!isIsoDay(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const t = Date.UTC(y!, (m ?? 1) - 1, d ?? 1) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Como a data se lê em relação a hoje. "past" NÃO é atraso — é só uma data que já passou. */
export type WhenKind = "none" | "past" | "today" | "tomorrow" | "soon";

export function whenKind(iso: IsoDay, todayIso: IsoDay): WhenKind {
  if (!isIsoDay(iso) || !isIsoDay(todayIso)) return "none";
  if (iso < todayIso) return "past";
  if (iso === todayIso) return "today";
  if (iso === shiftIso(todayIso, 1)) return "tomorrow";
  return "soon";
}

/**
 * Grupo temporal da lente "por data".
 * - `due`     → tem data de hoje ou de antes (é do dia de hoje, venha de quando vier)
 * - `next`    → tem data à frente
 * - `someday` → sem data (o normal do quadro)
 */
export type WhenGroup = "due" | "next" | "someday" | "later";
export const WHEN_GROUPS: readonly WhenGroup[] = ["due", "next", "someday", "later"];

export function whenGroup(iso: IsoDay, todayIso: IsoDay): WhenGroup {
  if (!isIsoDay(iso)) return "someday";
  return iso <= todayIso ? "due" : "next";
}

/** A tarefa já "chegou"? (é de hoje ou de antes, ou nem tem data) — quem entra no espelho do Hoje. */
export function isDueBy(iso: IsoDay, todayIso: IsoDay): boolean {
  return !isIsoDay(iso) || iso <= todayIso;
}

// ---------------------------------------------------------------------------
// Ordem
// ---------------------------------------------------------------------------

/** O mínimo que a ordenação precisa saber de uma linha. */
export interface Positioned {
  position: number;
  date: IsoDay;
  /** "Para depois" (payload.later): fora do Hoje, no último grupo da lente por data. */
  later?: boolean;
}

/**
 * Ordem dentro de um grupo temporal: quem tem data vem antes (data crescente); sem data mantém a
 * ORDEM MANUAL (position). Estável — empate nenhum reorganiza a lista sozinho (CONTRACTS §5).
 */
export function compareWhen(a: Positioned, b: Positioned): number {
  const da = isIsoDay(a.date) ? a.date : "";
  const db = isIsoDay(b.date) ? b.date : "";
  if (da && db && da !== db) return da < db ? -1 : 1;
  if (da && !db) return -1;
  if (!da && db) return 1;
  return a.position - b.position;
}

/** Agrupa por `due` · `next` · `someday`, já ordenado, devolvendo só os grupos com conteúdo. */
export function groupByWhen<T extends Positioned>(list: T[], todayIso: IsoDay): { key: WhenGroup; items: T[] }[] {
  const buckets = new Map<WhenGroup, T[]>();
  for (const it of list) {
    const g = it.later ? "later" : whenGroup(it.date, todayIso);
    const arr = buckets.get(g);
    if (arr) arr.push(it);
    else buckets.set(g, [it]);
  }
  return WHEN_GROUPS.filter((g) => (buckets.get(g)?.length ?? 0) > 0).map((g) => ({
    key: g,
    items: [...buckets.get(g)!].sort(compareWhen),
  }));
}

// ---------------------------------------------------------------------------
// Reordenação manual
// ---------------------------------------------------------------------------

export interface PositionUpdate {
  id: string;
  position: number;
}

/**
 * Mover uma linha uma casa pra cima/baixo DENTRO da lista visível.
 *
 * Devolve só as posições que mudaram (mutação estreita — CONTRACTS §10: dois PATCH de uma coluna,
 * nunca um "salvar a lista inteira"). As posições existentes viram "vagas": a lista reordenada
 * ocupa as mesmas vagas, então o resto do quadro (arquivadas, outras seções) não se mexe.
 * Vagas repetidas (dado antigo com position igual) são desempatadas aqui — duas posições iguais
 * não ordenam nada, e sem isso "mover" ficaria inerte.
 */
export function movePositions(
  list: readonly { id: string; position: number }[],
  index: number,
  dir: -1 | 1,
): PositionUpdate[] {
  const j = index + dir;
  if (index < 0 || index >= list.length || j < 0 || j >= list.length) return [];

  const slots = list.map((i) => i.position).sort((a, b) => a - b);
  for (let i = 1; i < slots.length; i++) {
    if (slots[i]! <= slots[i - 1]!) slots[i] = slots[i - 1]! + 1;
  }

  const next = [...list];
  const tmp = next[index]!;
  next[index] = next[j]!;
  next[j] = tmp;

  return next.map((it, i) => ({ id: it.id, position: slots[i]! })).filter((u, i) => u.position !== next[i]!.position);
}
