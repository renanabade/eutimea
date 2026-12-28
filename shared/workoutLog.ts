// shared/workoutLog.ts — o REGISTRO do treino de academia: peso × reps POR SÉRIE.
//
// POR QUE ESTE ARQUIVO EXISTE (argumento de ESTRUTURA, não de otimização):
//   1. O que foi FEITO nunca era gravado. Só existia a PRESCRIÇÃO (repMin/repMax) e UMA carga por
//      (dia, exercício) — string livre em item_flags. Com um valor só por dia, dropset, pirâmide e
//      rampa (peso mudando entre séries) são impossíveis de registrar: quem treina de verdade
//      anota peso × reps de CADA série. A prescrição é o plano; o log é o que aconteceu.
//   2. `lastEntryLog` devolve UM ponto (a última carga) e varre o Map de flags INTEIRO por
//      exercício — O(N×F). O dado de TODAS as datas já está no cliente; o que faltava era um
//      índice. Aqui a passada é UMA só (O(F+D)) e devolve a SÉRIE HISTÓRICA, não o ponto.
//
// COMO GUARDA (sem migration, sem chave nova): as flags `load` e `reps` vão na chave de SÉRIE que
// já existe — `setKey(srcId, occ, sessionId, exId, n)` (itemKey `sessionId:exId:sN`). item_flags é
// OUTRA tabela, com OUTRO fetch: `completedDates` (shared/workout.ts) itera doneKeys do
// completion_log e ignora todo itemKey com ":", então uma flag de série NUNCA avança a rotação.
// INVARIANTE (documentada em tests/workoutLog.test.ts, porque o vetor de quebra é alguém
// "otimizar" aquele filtro depois): se `completedDates` parar de ignorar itemKey com ":", marcar
// UMA série passa a avançar a volta inteira.
//
// RETROCOMPATIBILIDADE (CONTRACTS §4 — histórico nunca se apaga): a carga antiga vive em
// `loadKey` (`sessionId:exId`, sem `:sN`) e continua sendo LIDA; nada a reescreve nem apaga.
// PRECEDÊNCIA: se o dia tem QUALQUER registro por série, é lido só por série; senão, a carga
// legada sintetiza as séries — SEM reps (o formato antigo nunca teve reps: não se inventa).
//
// VERBATIM: carga e reps são STRING do jeito que a pessoa digitou ("102,5" em pt/fr/it/de).
// Nada aqui compara número, arredonda ou soma — somar kg×reps seria tonelagem, ou seja, placar.

import { parseKey } from "./keys";

/** Uma série de um exercício num dia. `load`/`reps` são o que a pessoa digitou (verbatim). */
export interface SetLog {
  n: number; // índice da série (0-based), o mesmo do setKey
  load?: string;
  reps?: string;
  done: boolean; // marcada no completion_log
}

/** Um DIA de um exercício. `legacy` = séries sintetizadas da carga antiga (sem registro por série). */
export interface DayLog {
  occ: string;
  sets: SetLog[]; // ordenadas por n
  /** carga do formato ANTIGO daquele dia, quando existe (nunca apagada — §4). */
  legacyLoad?: string;
  legacy: boolean;
}

/** exId → dias do MAIS RECENTE pro mais antigo. */
export type WorkoutLog = Map<string, DayLog[]>;

const SET_SUFFIX = /^s(\d+)$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

interface Acc {
  perSet: Map<number, { load?: string; reps?: string }>;
  done: Set<number>;
  legacyLoad?: string;
}

/**
 * Quebra o itemKey de uma chave desta sessão: `sessionId:exId:sN` → { exId, n }, ou
 * `sessionId:exId` (formato antigo) → { exId, n: null }. `null` quando a chave não é desta sessão.
 * Corta pela DIREITA: o sufixo `:sN` é o que decide, então um exId estranho não engana o parser.
 */
function splitItemKey(itemKey: string, sessionId: string): { exId: string; n: number | null } | null {
  const head = sessionId + ":";
  if (!itemKey.startsWith(head)) return null;
  const rest = itemKey.slice(head.length);
  if (!rest) return null;
  const cut = rest.lastIndexOf(":");
  if (cut > 0) {
    const m = SET_SUFFIX.exec(rest.slice(cut + 1));
    if (m) return { exId: rest.slice(0, cut), n: Number(m[1]) };
  }
  return { exId: rest, n: null };
}

/**
 * O índice do registro de UMA sessão: exId → dias → séries. UMA passada sobre as flags e UMA
 * sobre as done-keys (O(F+D) pra a ficha inteira, não por exercício), lendo os DOIS formatos.
 */
export function buildWorkoutLog(
  sourceId: string,
  sessionId: string,
  flags: Map<string, Map<string, string | null>> | undefined,
  doneKeys: Set<string>,
): WorkoutLog {
  const acc = new Map<string, Map<string, Acc>>();
  const bucket = (exId: string, occ: string): Acc => {
    let byOcc = acc.get(exId);
    if (!byOcc) acc.set(exId, (byOcc = new Map()));
    let b = byOcc.get(occ);
    if (!b) byOcc.set(occ, (b = { perSet: new Map(), done: new Set() }));
    return b;
  };
  /** sourceId + data + "é desta sessão?" — o filtro comum das duas passadas. */
  const locate = (key: string) => {
    let parsed;
    try {
      parsed = parseKey(key);
    } catch {
      return null;
    }
    if (parsed.sourceId !== sourceId) return null;
    if (!ISO.test(parsed.occurrenceKey)) return null;
    const split = splitItemKey(parsed.itemKey, sessionId);
    return split ? { occ: parsed.occurrenceKey, ...split } : null;
  };

  if (flags) {
    for (const [key, inner] of flags) {
      const at = locate(key);
      if (!at) continue;
      const load = inner.get("load")?.trim() || undefined;
      const reps = inner.get("reps")?.trim() || undefined;
      if (!load && !reps) continue;
      const b = bucket(at.exId, at.occ);
      if (at.n == null) {
        // formato ANTIGO: uma carga pro dia inteiro. Nunca teve reps — o que vier junto se ignora.
        if (load) b.legacyLoad = load;
      } else {
        b.perSet.set(at.n, { load, reps });
      }
    }
  }
  for (const key of doneKeys) {
    const at = locate(key);
    if (!at || at.n == null) continue; // chave de SESSÃO/carga não é série marcada
    bucket(at.exId, at.occ).done.add(at.n);
  }

  const out: WorkoutLog = new Map();
  for (const [exId, byOcc] of acc) {
    const days: DayLog[] = [];
    for (const [occ, b] of byOcc) {
      const perSet = b.perSet.size > 0; // PRECEDÊNCIA: registro por série manda no dia
      const idx = new Set<number>(b.done);
      if (perSet) for (const n of b.perSet.keys()) idx.add(n);
      else if (b.legacyLoad && idx.size === 0) idx.add(0); // carga legada sem série marcada: 1 linha
      if (idx.size === 0) continue;
      const sets = [...idx]
        .sort((x, y) => x - y)
        .map<SetLog>((n) =>
          perSet ? { n, ...b.perSet.get(n), done: b.done.has(n) } : { n, load: b.legacyLoad, done: b.done.has(n) },
        );
      days.push({ occ, sets, legacyLoad: b.legacyLoad, legacy: !perSet && !!b.legacyLoad });
    }
    days.sort((a, z) => z.occ.localeCompare(a.occ)); // recente primeiro
    out.set(exId, days);
  }
  return out;
}

/** O dia `occ` de um exercício (o que está registrado hoje, por exemplo). */
export function dayLog(log: WorkoutLog, exId: string, occ: string): DayLog | undefined {
  return log.get(exId)?.find((d) => d.occ === occ);
}

/** Os últimos dias ANTES de `occ` (recente primeiro) — o "antes" do exercício. Nunca inclui hoje. */
export function daysBefore(log: WorkoutLog, exId: string, occ: string, limit = 5): DayLog[] {
  const days = log.get(exId);
  if (!days) return [];
  const out: DayLog[] = [];
  for (const d of days) {
    if (d.occ >= occ) continue;
    out.push(d);
    if (out.length >= limit) break;
  }
  return out;
}

/** Uma série em texto: "57×8" · só carga "57" · só reps "×8" · feita e sem número "✓". */
export function formatSet(s: SetLog): string {
  if (s.load && s.reps) return `${s.load}×${s.reps}`;
  if (s.load) return s.load;
  if (s.reps) return `×${s.reps}`;
  return s.done ? "✓" : "";
}

/** O dia em texto: "57×8 · 57×8 · 55×7". Sem soma, sem média, sem comparação — só o que foi feito. */
export function formatSets(day: DayLog): string {
  return day.sets.map(formatSet).filter(Boolean).join(" · ");
}

/**
 * O FANTASMA de uma série (placeholder, nunca defaultValue — nada é gravado sem ato explícito):
 * o valor do MESMO índice no último dia registrado; se aquele dia teve menos séries, a última
 * dele. A carga legada de HOJE tem precedência (é o valor do próprio dia, só que no formato
 * antigo). Sem histórico, cai na prescrição do exercício (que é do usuário, não chute do app).
 */
export function setSuggestion(
  log: WorkoutLog,
  exId: string,
  occToday: string,
  n: number,
  fallback?: { load?: number | string; repMin?: number; repMax?: number },
): { load?: string; reps?: string } {
  const prev = daysBefore(log, exId, occToday, 1)[0];
  const ref = prev ? (prev.sets.find((s) => s.n === n) ?? prev.sets[prev.sets.length - 1]) : undefined;
  const legacyToday = dayLog(log, exId, occToday)?.legacyLoad;
  const fbLoad = fallback?.load != null && String(fallback.load).trim() ? String(fallback.load) : undefined;
  const fbReps = fallback?.repMax ?? fallback?.repMin;
  return {
    load: legacyToday ?? ref?.load ?? fbLoad,
    reps: ref?.reps ?? (fbReps != null ? String(fbReps) : undefined),
  };
}
