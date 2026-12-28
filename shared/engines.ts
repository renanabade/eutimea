// shared/engines.ts — getItemsForDate por MOTOR de fonte (ARCHITECTURE §5–6, CONTRACTS §1).
//
// O Today é ESPELHO: para cada fonte não-oculta, o motor recomputa quais itens aparecem hoje e
// devolve a CHAVE CANÔNICA de cada um (shared/keys.ts) — a marcação é por chave, nunca por estado
// local. Tipos que não têm "item do dia" (reading_list, note, picker, calendar, timetable)
// devolvem []; a grade é lida separadamente como informação, nunca como linha marcável.

import type { Source, SourceItem } from "./types";
import type { OccurrenceGranularity } from "./occurrence";
import { occurrenceKey, isoDate } from "./occurrence";
import { sourceKey } from "./keys";
import { activePlannerPeriod, disciplineInPeriod, readDisciplinePeriods } from "./plannerConfig";
import { taskCompletionKey, taskRecurrence, taskRecursOn } from "./taskRecurrence";

/** Período do dia do ritmo — solto, SEM horário (CONTRACTS/ARCHITECTURE §6: anti-horário). */
export type Moment = "manha" | "tarde" | "noite";
export const MOMENTS: Moment[] = ["manha", "tarde", "noite"];

/** Uma linha riscável que o Today renderiza (já com a chave de conclusão pronta). */
export interface TodayLine {
  source_key: string;
  item_id: string;
  title: string; // dado do usuário — verbatim
  moment?: Moment | null; // só no ritmo; null = sem período definido
  time?: string | null; // ritmo: HORA opcional (anotação "HH:MM"), NUNCA agendamento — a Agenda é que agenda
}

/** Granularidade efetiva: a do config, com fallback pelo tipo (CONTRACTS §3). */
export function granularityOf(source: Source): OccurrenceGranularity | null {
  const explicit = source.config.occurrence_granularity;
  if (explicit) return explicit;
  switch (source.type) {
    case "list":
    case "cycle":
    case "planner":
    case "workout":
      return "date"; // workout marca por dia (a "sessão"); ver shared/workout.ts
    case "rhythm":
      return "week";
    case "reading_list":
    case "shopping":
      return "identity"; // shopping: "no carrinho" é por item, persistente — NUNCA reseta por data
    case "tasks":
      // Regra padrão das tarefas antigas. Séries recorrentes optam por uma chave de data por item,
      // sem trocar a granularidade da fonte inteira nem migrar os itens existentes.
      return "identity";
    default:
      return null; // picker, note, calendar e timetable não entram no Today por chave
  }
}

const visible = (items: SourceItem[]) => items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);

/** "HH:MM" de verdade? Qualquer outra coisa (lixo, vazio, ausente) conta como SEM hora. */
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export function rhythmTime(v: unknown): string {
  return typeof v === "string" && HHMM_RE.test(v) ? v : "";
}

/**
 * A que período do dia uma hora "HH:MM" pertence — a MESMA régua da Agenda (eventPeriod, em
 * src/features/today/day.ts): antes do meio-dia manhã, antes das 18h tarde, senão noite.
 *
 * Serve pra SUGERIR o período quando a pessoa anota uma hora, nunca pra impor: dava pra escolher
 * "manhã" e anotar 21:00, e as duas informações ficavam brigando na mesma linha (relato do autor,
 * 2026-08-05). A escolha manual continua vencendo — isto só preenche o que está vazio e, quando
 * discorda, oferece a troca em voz baixa.
 */
export function momentOfTime(hhmm: unknown): Moment | null {
  const t = rhythmTime(hhmm);
  if (!t) return null;
  const h = Number(t.slice(0, 2));
  if (h < 12) return "manha";
  if (h < 18) return "tarde";
  return "noite";
}

/** Posição do período na régua do dia. Sem período (ou lixo) vai por último — "quando der". */
const MOMENT_RANK: Record<string, number> = { manha: 0, tarde: 1, noite: 2 };
function momentRank(moment: unknown): number {
  return typeof moment === "string" && moment in MOMENT_RANK ? MOMENT_RANK[moment]! : 3;
}

/**
 * A ORDEM DO RITMO, uma só pro app inteiro: **período → horário ASC → posição**.
 *
 *   1. manhã < tarde < noite < sem período. O período é a estrutura primária e NUNCA é achatado:
 *      ordenar tudo pela hora misturaria as três colunas num varal só.
 *   2. dentro do período, quem anotou hora vem antes, em ordem crescente;
 *   3. quem não anotou vem depois dos que anotaram;
 *   4. empate → o sort é estável e a lista já chega ordenada por `position`, então a ordem manual
 *      que a pessoa escolheu é preservada de graça.
 *
 * NÃO transforma o ritmo em agenda: a hora continua sendo ANOTAÇÃO opcional (ARCHITECTURE §1 —
 * rotina sem horário fixo) e quem não anota nada não perde o lugar que escolheu.
 *
 * Por que existe com o período dentro: o Hoje já ordenava pela hora (2026-08-05, "8h e 10h criados
 * fora de ordem liam 10h antes de 8h"), mas a PÁGINA do Ritmo ordenava só por `position` — as duas
 * telas mostravam a mesma semana em ordens diferentes, e a matriz podia ler 22:00 acima de 07:00.
 * O comparador mora aqui, em shared/, exatamente pra não existir uma segunda régua.
 */
export function compareRhythmOrder(
  a: { moment?: unknown; time?: unknown },
  b: { moment?: unknown; time?: unknown },
): number {
  const ra = momentRank(a.moment);
  const rb = momentRank(b.moment);
  if (ra !== rb) return ra - rb;

  const ta = rhythmTime(a.time);
  const tb = rhythmTime(b.time);
  if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
  if (ta && !tb) return -1;
  if (!ta && tb) return 1;
  return 0; // empate: o sort estável preserva a ordem manual (position)
}

/**
 * `payload.dow` cai neste dia da semana?
 *
 * UMA regra pro app inteiro (ritmo E ciclo): a lista `[1,3,5]` é "seg/qua/sex" numa tarefa só;
 * o escalar `1` é o formato legado (o form do ciclo gravava um dia); ausente/vazio = todo dia.
 *
 * Antes o ciclo (Casa) só comparava escalar — "varrer seg/qua/sex" exigia criar "varrer" 3×, e o
 * usuário fugia pro Ritmo, que já aceitava lista. A matriz da Casa (H3) já desenhava 1 tarefa × 7
 * dias: a tela prometia o que o motor não entregava.
 */
export function hitsDow(d: unknown, dow: number): boolean {
  if (d == null || d === "") return true; // sem dias = todo dia
  if (Array.isArray(d)) return d.length === 0 || d.map(Number).includes(dow); // lista vazia idem
  return Number(d) === dow;
}

/**
 * Itens de UMA fonte que aparecem na data dada, já com source_key.
 * `items` deve conter só os itens daquela fonte.
 */
export function getItemsForDate(source: Source, items: SourceItem[], date: Date): TodayLine[] {
  if (source.hidden) return [];

  switch (source.type) {
    // Tarefas do dia: cada item aparece hoje; chave por (data, item) → reset diário.
    case "list": {
      const occ = occurrenceKey("date", { date });
      // Item avulso (payload.day) vale só no próprio dia: à meia-noite sai da tela, sem apagar dado.
      const day = isoDate(date);
      return visible(items)
        .filter((it) => typeof it.payload?.day !== "string" || it.payload.day === day)
        .map((it) => ({
          item_id: it.id,
          title: it.title,
          source_key: sourceKey(source.id, occ, it.id),
        }));
    }

    // Ritmo semanal: O DIA TEM IDENTIDADE (DNA do firelink: getRotinaForDate = plano[dow]).
    // Cada item pertence a dias da semana via payload.dow (array 0=dom..6=sáb; AUSENTE = todo
    // dia; número único = legado kind "weekday", que agora é marcável). Chave por (semana+dow,
    // item) → a marca de cada dia persiste a semana inteira (auditoria do não-feito) e reseta
    // toda segunda. payload.moment (manhã/tarde/noite) agrupa no Hoje — nunca horário.
    // Âncoras (kind "anchor") seguem como referência fixa: não viram checkbox.
    case "rhythm": {
      const dow = date.getDay();
      const occ = occurrenceKey("week", { date, dow });
      return (
        visible(items)
          .filter((it) => it.kind !== "anchor")
          .filter((it) => hitsDow(it.payload.dow, dow))
          .map((it) => {
            const raw = it.payload.moment;
            const moment = MOMENTS.includes(raw as Moment) ? (raw as Moment) : null;
            const time = rhythmTime(it.payload.time) || null;
            return {
              item_id: it.id,
              title: it.title,
              source_key: sourceKey(source.id, occ, it.id),
              moment,
              time,
            };
          })
          // período → hora → posição, a MESMA régua da página do Ritmo (compareRhythmOrder)
          .sort(compareRhythmOrder)
      );
    }

    // Ciclo (cycle): rotina semanal que CICLA em N semanas (padrão 4). Cada item tem payload.dow
    // (0=dom..6=sáb) e uma recorrência. payload.cycle aceita uma semana legada OU várias semanas
    // explícitas; quando está vazio, payload.freq define um intervalo CONTÍNUO na linha do tempo.
    // O intervalo nunca depende do tamanho do ciclo: quinzenal é sempre 2 semanas e a antiga chave
    // "mensal" significa 4 semanas. Isso evita 8→8 e a quebra 13→1 de ciclos ímpares.
    // "diaria"/"semanal" aparecem toda semana. Chave por (data, item) → marcação por dia.
    case "cycle": {
      const weeks = Math.max(1, Number(source.config.cycle_weeks ?? 4));
      const epochIso = typeof source.config.epoch === "string" ? source.config.epoch : CYCLE_EPOCH;
      const dow = date.getDay();
      const cycle = cycleOfDate(date, epochIso, weeks);
      const occ = occurrenceKey("date", { date });
      return visible(items)
        .filter((it) => {
          const freq = typeof it.payload.freq === "string" ? it.payload.freq : "semanal";
          // "Diária" aparece nos 7 dias: IGNORA o filtro de dow (auditoria #4 — antes caía num dia
          // só, igual "semanal", e "tomar remédio · Diária" virava tarefa de um dia). Os demais
          // (semanal/quinzenal/mensal) caem nos dias do item — que agora podem ser VÁRIOS
          // (hitsDow: "varrer seg/qua/sex" é UMA tarefa, não três). A freq segue decidindo as
          // SEMANAS; o dia decide os DIAS.
          if (freq !== "diaria" && !hitsDow(it.payload.dow, dow)) return false;
          const explicitWeeks = cycleWeeksOf(it.payload.cycle, weeks);
          // Semanas explícitas vencem (compat: o formato antigo era um único número).
          if (explicitWeeks.length > 0) return explicitWeeks.includes(cycle);
          // Sem semana explícita: o intervalo é absoluto, não reinicia na borda do ciclo.
          const weekIndex = weeksSinceEpoch(date, epochIso);
          if (freq === "quinzenal") return positiveMod(weekIndex, 2) === 0;
          if (freq === "mensal") return positiveMod(weekIndex, 4) === 0;
          return true; // diaria/semanal: toda semana
        })
        .map((it) => ({
          item_id: it.id,
          title: it.title,
          source_key: sourceKey(source.id, occ, it.id),
        }));
    }

    // Planner: itens fixados a uma DATA concreta (payload.date 'YYYY-MM-DD'); aparecem só nesse dia.
    // Chave por (data, item) → marcação no dia. Disciplinas/cor/prazo são adorno de exibição.
    case "planner": {
      const today = isoDate(date);
      const occ = occurrenceKey("date", { date });
      // Semestres: só as disciplinas do período em vigor chegam ao Hoje.
      const period = activePlannerPeriod(source.config, today);
      const outside = new Set(
        readDisciplinePeriods(source.config)
          .filter((d) => !disciplineInPeriod(d, period))
          .map((d) => d.key),
      );
      return visible(items)
        .filter((it) => it.payload.date === today && !outside.has(String(it.payload.discipline ?? "")))
        .map((it) => ({
          item_id: it.id,
          title: it.title,
          source_key: sourceKey(source.id, occ, it.id),
        }));
    }

    // Tarefas comuns: chave estável por item. Séries recorrentes: chave por data da ocorrência,
    // mantendo a identidade do item como série e o histórico de cada conclusão em separado.
    // Devolve só os ATIVOS (state ausente = "active"); arquivados/lixeira não compõem o dia.
    // O Today mostra os ABERTOS (filtra os já-feitos via doneKeys na renderização).
    //
    // DATA OPCIONAL (2026-07-29, `payload.date` 'YYYY-MM-DD'): a tarefa marcada pra semana que vem
    // SAI do hoje até o dia chegar — era o verbo que faltava, e a razão de o card do Hoje despejar
    // o quadro inteiro e cortar num teto arbitrário. Sem data continua entrando (o quadro é o lar
    // do que não tem dia marcado): nada some de quem já usava. Data de hoje ou de antes vem
    // PRIMEIRO, em ordem de data — quem marcou um dia ganha a frente de quem não marcou nenhum.
    // Não existe "atrasada": uma data de ontem é só uma data que já passou, e segue aqui.
    case "tasks": {
      const todayIso = isoDate(date);
      const dateOf = (it: SourceItem) => (typeof it.payload.date === "string" ? it.payload.date : "");
      const deadlineReached = (it: SourceItem) =>
        typeof it.payload.deadline === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(it.payload.deadline) &&
        it.payload.deadline <= todayIso;
      // "Para depois" (payload.later) sai do Hoje até a pessoa trazer de volta; fixada no Hoje vence.
      return (
        visible(items)
          .filter((it) => (it.payload.state ?? "active") === "active")
          // Prazo (payload.deadline) que chegou traz a tarefa para o Hoje, mesmo com "quando fazer"
          // mais à frente ou deixada para depois: o prazo não espera.
          .filter((it) => it.payload.later !== true || it.payload.today === true || deadlineReached(it))
          .filter((it) => {
            if (taskRecurrence(it.payload)) return taskRecursOn(it.payload, todayIso);
            const d = dateOf(it);
            return !d || d <= todayIso || deadlineReached(it);
          })
          .sort((a, b) => {
            const da = dateOf(a),
              db = dateOf(b);
            if (da && db) return da < db ? -1 : da > db ? 1 : 0;
            if (da) return -1;
            if (db) return 1;
            return 0; // sem data dos dois lados: ordem do quadro (sort estável)
          })
          .map((it) => ({
            item_id: it.id,
            title: it.title,
            source_key: taskCompletionKey(source.id, it.id, it.payload, todayIso),
          }))
      );
    }

    // Sem item-do-dia por chave POR AQUI: browsable, mas entram no Today por caminho próprio.
    // - calendar: suas linhas vivem em agenda_events (não em source_items).
    // - workout: o "próximo" da rotação depende do completion_log (shared/workout.ts), que este
    //   motor puro não recebe — o Today o trata como caso especial, igual a calendar/reading_list.
    // - shopping: lista persistente (identity); o Today a trata como caso especial (card com a
    //   soma), rendendo o preço/qtde que este motor de riscar simples não carrega.
    default:
      return [];
  }
}

/** Época do ciclo (uma SEGUNDA-feira) quando a fonte não define `config.epoch`. 2024-01-01 é segunda. */
export const CYCLE_EPOCH = "2024-01-01";

/** ISO ('YYYY-MM-DD') da segunda-feira da semana de `date` (local). */
export function mondayIso(date: Date): string {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // 0=dom → recua 6; 1=seg → recua 0
  return isoDate(d);
}

/** Semana do ciclo (1..weeks) em que `date` cai, contada em semanas inteiras desde `epochIso`. */
export function cycleOfDate(date: Date, epochIso: string, weeks: number): number {
  const wk = weeksSinceEpoch(date, epochIso);
  return (((wk % weeks) + weeks) % weeks) + 1;
}

/** Normaliza a seleção manual de semanas. Aceita o número legado e a lista nova, sem migrar dado. */
export function cycleWeeksOf(value: unknown, cycleLength: number): number[] {
  const raw = Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
  return [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= cycleLength))].sort(
    (a, b) => a - b,
  );
}

/** Índice inteiro da semana na linha do tempo da fonte; zero é a semana da época. */
function weeksSinceEpoch(date: Date, epochIso: string): number {
  return Math.floor(daysBetweenIso(epochIso, mondayIso(date)) / 7);
}

const positiveMod = (value: number, divisor: number): number => ((value % divisor) + divisor) % divisor;

/** Dias inteiros entre duas datas ISO ('YYYY-MM-DD'), em horário local (meio-dia, livre de DST). */
function daysBetweenIso(aIso: string, bIso: string): number {
  const MS = 86_400_000;
  const [ay, am, ad] = aIso.split("-").map(Number);
  const [by, bm, bd] = bIso.split("-").map(Number);
  const a = new Date(ay!, (am ?? 1) - 1, ad ?? 1, 12, 0, 0, 0).getTime();
  const b = new Date(by!, (bm ?? 1) - 1, bd ?? 1, 12, 0, 0, 0).getTime();
  return Math.round((b - a) / MS);
}

/** True se a fonte contribui com algum card para o Today na data dada. */
export function appearsToday(source: Source, items: SourceItem[], date: Date): boolean {
  return getItemsForDate(source, items, date).length > 0;
}

export interface BehindLine {
  source_id: string;
  item_id: string;
  title: string;
  date: string;
  source_key: string;
}

/** "Ficou para trás": tarefas com data vencida e atividades de Estudos de dias passados (até
 *  `windowDays`, só do período em vigor). Ritmo, listas e Casa ficam de fora de propósito: são
 *  rotina que recomeça, e acumular o que passou viraria cobrança. Quem filtra o já feito é a tela. */
export function behindCandidates(source: Source, items: SourceItem[], date: Date, windowDays = 30): BehindLine[] {
  if (source.hidden) return [];
  const today = isoDate(date);
  const oldest = isoDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() - windowDays));
  const dateOf = (it: SourceItem) => (typeof it.payload.date === "string" ? it.payload.date : "");
  if (source.type === "tasks") {
    return (
      visible(items)
        // Fixada no Hoje fica no bloco do dia, não em "Ficou para trás", até concluir ou desafixar.
        .filter(
          (it) =>
            (it.payload.state ?? "active") === "active" &&
            it.payload.today !== true &&
            it.payload.later !== true &&
            !taskRecurrence(it.payload) &&
            dateOf(it) !== "" &&
            dateOf(it) < today,
        )
        .map((it) => ({
          source_id: source.id,
          item_id: it.id,
          title: it.title,
          date: dateOf(it),
          source_key: taskCompletionKey(source.id, it.id, it.payload, today),
        }))
    );
  }
  if (source.type === "planner") {
    const period = activePlannerPeriod(source.config, today);
    const outside = new Set(
      readDisciplinePeriods(source.config)
        .filter((d) => !disciplineInPeriod(d, period))
        .map((d) => d.key),
    );
    return visible(items)
      .filter((it) => {
        const d = dateOf(it);
        return d !== "" && d < today && d >= oldest && !outside.has(String(it.payload.discipline ?? ""));
      })
      .map((it) => ({
        source_id: source.id,
        item_id: it.id,
        title: it.title,
        date: dateOf(it),
        source_key: sourceKey(source.id, dateOf(it), it.id),
      }));
  }
  return [];
}

/** Data de um item ainda por vir: `date` é o dia da prova, da entrega ou do prazo. */
export type ComingLine = BehindLine;

/** "Próximos dias": provas e entregas de Estudos e tarefas com prazo, de amanhã até `windowDays`.
 *  Revisões, aulas e tarefas só com "quando fazer" ficam de fora: têm o próprio dia e encheriam o
 *  Hoje. A disciplina vale pelo período da data da prova. Quem filtra o já feito é a tela. */
export function comingCandidates(source: Source, items: SourceItem[], date: Date, windowDays = 14): ComingLine[] {
  if (source.hidden) return [];
  const today = isoDate(date);
  const last = isoDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() + windowDays));
  const inWindow = (value: unknown): value is string =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value > today && value <= last;
  if (source.type === "tasks") {
    return visible(items).flatMap((it) => {
      const deadline = it.payload.deadline;
      if ((it.payload.state ?? "active") !== "active" || taskRecurrence(it.payload) || !inWindow(deadline)) return [];
      return [
        {
          source_id: source.id,
          item_id: it.id,
          title: it.title,
          date: deadline,
          source_key: taskCompletionKey(source.id, it.id, it.payload, today),
        },
      ];
    });
  }
  if (source.type === "planner") {
    const disciplines = readDisciplinePeriods(source.config);
    return visible(items).flatMap((it) => {
      const day = it.payload.date;
      if (!it.payload.exam || !inWindow(day)) return [];
      const discipline = disciplines.find((d) => d.key === it.payload.discipline);
      if (discipline && !disciplineInPeriod(discipline, activePlannerPeriod(source.config, day))) return [];
      return [
        {
          source_id: source.id,
          item_id: it.id,
          title: it.title,
          date: day,
          source_key: sourceKey(source.id, day, it.id),
        },
      ];
    });
  }
  return [];
}
