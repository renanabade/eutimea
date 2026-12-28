// shared/rhythmStreak.ts — A SEQUÊNCIA DO RITMO. Núcleo puro, sem D1 e sem relógio.
//
// A decisão de 2026-09-03 ("informação, nunca cobrança", sem XP nem placar) foi SUBSTITUÍDA em
// 2026-11-02 pela progressão de docs/ARCHITECTURE.md §13: sequência da conta, XP, níveis,
// congelamento e amigos. Este núcleo segue válido para o DIA COMPLETO do Ritmo, que vira o "dia
// perfeito" da progressão; a sequência da conta terá regra própria (item planejado, não o Ritmo
// inteiro). As propriedades abaixo continuam valendo nos dois.
//
// A regra, inteira:
//
//   • Um dia é PROGRAMADO quando existe pelo menos um item do Ritmo que cai nele (payload.dow) e
//     que já existia naquele dia.
//   • Um dia programado CONTA quando TODOS os itens programados dele estão marcados.
//   • Um dia SEM item programado é NEUTRO: não conta e não quebra. Ele é atravessado como se não
//     existisse — quem descansa no domingo não perde nada por descansar no domingo.
//   • O dia de HOJE nunca quebra. Ele ainda está aberto: a sequência é apurada até ontem e ganha
//     +1 quando o dia fecha. Sem isso, abrir o app de manhã mostraria a sequência zerada todo dia,
//     que é exatamente a cara de cobrança que este produto não tem.
//
// Duas propriedades que não são detalhe, são o produto:
//
//   1. NENHUM DIA ANTERIOR À EXISTÊNCIA DO ITEM É COBRADO (`since`). Sem isso, adicionar um hábito
//      novo hoje faria o app olhar pra trás, decidir que você "faltou" com ele nos últimos meses e
//      matar a sequência — punir a pessoa por querer melhorar a rotina. É o oposto do produto.
//   2. O cálculo é DETERMINÍSTICO e não usa o relógio do cliente. Quem diz que dia é hoje é o
//      chamador, com o fuso da conta; o passado é reconstruído das chaves de conclusão, que já
//      carregam a data local em que a marca foi feita.
//
// LIMITE HONESTO: "programado" é lido da configuração ATUAL do ritmo. Mudar os dias de um item
// reescreve o passado dele (o `since` protege só o começo, não as edições). Guardar um histórico
// de configuração seria um sistema inteiro; a decisão foi não construí-lo.

import { hitsDow } from "./engines";
import { sourceKey } from "./keys";
import { fromIso, isoDate, weekOccurrenceKey } from "./occurrence";

/** Um item do Ritmo, reduzido ao que a sequência precisa saber. */
export interface RhythmStreakSlot {
  itemId: string;
  /** `payload.dow`: lista, escalar legado, ou ausente = todo dia (mesma régua de hitsDow). */
  dow: unknown;
  /** 'YYYY-MM-DD' local do dia em que o item passou a existir. Ausente = sempre existiu. */
  since?: string | null;
}

export interface RhythmStreak {
  /** Dias na sequência atual (apurada até ontem; hoje entra quando fecha). */
  current: number;
  /** A melhor sequência dentro da janela varrida. */
  best: number;
  /** O dia de hoje, para a frase discreta do popover. Nada de placar. */
  today: { programmed: number; done: number };
}

export type RhythmDayState = "rest" | "future" | "complete" | "partial" | "open";
export interface RhythmDayProgress {
  date: string;
  state: RhythmDayState;
  programmed: number;
  done: number;
}

export function rhythmDayProgress(
  sourceId: string,
  slots: RhythmStreakSlot[],
  doneKeys: ReadonlySet<string>,
  date: string,
  today: string,
): RhythmDayProgress {
  const day = fromIso(date);
  const programmed = slots.filter((slot) => (!slot.since || slot.since <= date) && hitsDow(slot.dow, day.getDay()));
  if (date > today) return { date, state: "future", programmed: programmed.length, done: 0 };
  if (!programmed.length) return { date, state: "rest", programmed: 0, done: 0 };
  const occurrence = weekOccurrenceKey(day, day.getDay());
  const done = programmed.filter((slot) => doneKeys.has(sourceKey(sourceId, occurrence, slot.itemId))).length;
  const state: RhythmDayState = done === programmed.length ? "complete" : done > 0 ? "partial" : "open";
  return { date, state, programmed: programmed.length, done };
}

export interface RhythmProgress extends RhythmStreak {
  consideredSince: string;
  days: RhythmDayProgress[];
}

/** Teto de varredura. Dois anos: cobre qualquer sequência real e mantém a consulta barata e
 *  previsível. Uma sequência mais antiga que isso aparece truncada — e tudo bem. */
export const RHYTHM_STREAK_WINDOW_DAYS = 730;

export interface RhythmStreakInput {
  sourceId: string;
  slots: RhythmStreakSlot[];
  /** As `source_key` marcadas desta fonte (o chamador já filtrou por user_id / acesso). */
  doneKeys: ReadonlySet<string>;
  /** 'YYYY-MM-DD' de hoje NO FUSO DA CONTA. Nunca derivado aqui dentro, de propósito. */
  today: string;
  windowDays?: number;
}

export function computeRhythmProgress(input: RhythmStreakInput): RhythmProgress {
  const { sourceId, slots, doneKeys } = input;
  const janela = Math.max(1, input.windowDays ?? RHYTHM_STREAK_WINDOW_DAYS);
  const hoje = fromIso(input.today);

  let sequencia = 0;
  let melhor = 0;
  const hojeConta = { programmed: 0, done: 0 };
  const days: RhythmDayProgress[] = [];

  // do mais antigo para o mais novo: a sequência é uma corrida que só quebra num dia FALHO.
  for (let atras = janela - 1; atras >= 0; atras--) {
    const dia = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - atras, 12, 0, 0, 0);
    const iso = isoDate(dia);
    const dow = dia.getDay();
    const ehHoje = atras === 0;

    const dayProgress = rhythmDayProgress(sourceId, slots, doneKeys, iso, input.today);
    days.push(dayProgress);
    const programados = slots.filter((s) => (!s.since || s.since <= iso) && hitsDow(s.dow, dow));
    // dia sem nada programado: NEUTRO. `continue` sem tocar na sequência é o que faz o domingo de
    // descanso ser atravessado em vez de virar uma falta.
    if (programados.length === 0) continue;

    const ocorrencia = weekOccurrenceKey(dia, dow);
    const feitos = programados.filter((s) => doneKeys.has(sourceKey(sourceId, ocorrencia, s.itemId))).length;
    if (ehHoje) {
      hojeConta.programmed = programados.length;
      hojeConta.done = feitos;
    }

    if (feitos === programados.length) {
      sequencia += 1;
      if (sequencia > melhor) melhor = sequencia;
      continue;
    }
    // hoje ainda está em aberto: não conta e NÃO quebra (a sequência fica valendo a de ontem).
    if (ehHoje) continue;
    sequencia = 0;
  }

  return { current: sequencia, best: melhor, today: hojeConta, consideredSince: days[0]!.date, days };
}

export function computeRhythmStreak(input: RhythmStreakInput): RhythmStreak {
  const { current, best, today } = computeRhythmProgress(input);
  return { current, best, today };
}
