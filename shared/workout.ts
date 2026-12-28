// shared/workout.ts — motor da fonte `workout` (Academia / treinos).
//
// Dois MODOS, escolha do usuário em config.mode (ARCHITECTURE §5):
//   • "sequence" — rotação A→B→C→…→A que avança A CADA SESSÃO CONCLUÍDA, NÃO pela data.
//     Faltar um dia não bagunça a ordem: o "próximo" é sempre o que segue na volta. O índice do
//     próximo = (nº de sessões concluídas ANTES da data) mod N — DERIVADO do completion_log
//     (espelho, CONTRACTS §1/§4), sem cursor mutável paralelo.
//   • "fixed" — cada treino fixado a dias da semana (payload.dow 0=dom..6=sáb). O dia mostra o(s)
//     treino(s) daquele dia-da-semana; nenhum casa = descanso.
//
// Ambos marcam por chave de DATA (granularidade `date`): uma "sessão" é "treinei tal dia".
// Letras (A, B, C…) derivam da POSIÇÃO do item — o nº de treinos é livre (AB, ABC, ABCDE…).

import type { Source, SourceItem } from "./types";
import { isoDate } from "./occurrence";
import { sourceKey, parseKey } from "./keys";

export type WorkoutMode = "fixed" | "sequence";

/** Modo da fonte; sequência é o padrão (rotação por conclusão). */
export function workoutMode(source: Source): WorkoutMode {
  return source.config.mode === "fixed" ? "fixed" : "sequence";
}

/** Cronômetro de descanso ligado? Opt-out SIMPLES pela config da FONTE: `config.rest_timer === false`
 *  desliga o contador regressivo que aparece ao marcar uma série. Ausente (ou qualquer outro valor)
 *  = ligado (o padrão). Leitura pura — não há UI de config nova; o dono edita a config quando/se
 *  quiser desligar. */
export function restTimerEnabled(source: Source): boolean {
  return source.config.rest_timer !== false;
}

/** Segundos → "m:ss" (contador de descanso; mesmo estilo m:ss do pacePerKm). Clampa negativo em 0. */
export function mmss(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const visibleWorkouts = (items: SourceItem[]) => items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);

/** Letra do treino pela posição (0→A, 1→B…). payload.label sobrescreve. Acima de Z, número. */
export function workoutLetter(item: SourceItem | undefined, index: number): string {
  const custom = item?.payload?.label;
  if (typeof custom === "string" && custom.trim()) return custom.trim();
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

/** Dias-da-semana (0=dom..6=sáb) de um treino no modo fixo. */
export function workoutDows(item: SourceItem): number[] {
  const raw = item.payload?.dow;
  const arr = Array.isArray(raw) ? raw : typeof raw === "number" ? [raw] : [];
  return arr.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
}

/** Datas (ISO) em que esta fonte teve a SESSÃO concluída — derivadas do conjunto de done-keys.
 * CONTA SÓ chaves de sessão: itemKey = id da sessão, SEM `:`. As chaves de série individual
 * (itemKey composto `sessionId:exId:sN`, introduzidas com os exercícios) NÃO contam — senão marcar
 * uma única série injetaria a data no contador e a rotação `sequence` avançaria sem a sessão ter
 * sido terminada. As chaves de sessão que já existem nunca têm `:`, então o filtro é retrocompatível. */
function completedDates(sourceId: string, doneKeys: Set<string>): Set<string> {
  const dates = new Set<string>();
  for (const k of doneKeys) {
    let parsed;
    try {
      parsed = parseKey(k);
    } catch {
      continue; // chave de formato inesperado — ignora
    }
    if (parsed.sourceId !== sourceId) continue;
    if (parsed.itemKey.includes(":")) continue; // chave de série, não de sessão — não avança a volta
    if (/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey)) dates.add(parsed.occurrenceKey);
  }
  return dates;
}

/** Chave de UMA série (`sessionId:exId:sN`), não da sessão. Série marcada não é treino concluído. */
export function isWorkoutSetKey(key: string): boolean {
  try {
    return parseKey(key).itemKey.includes(":");
  } catch {
    return false;
  }
}

/** Sessões concluídas (data + sessão), sem as chaves de série. */
function completedSessions(sourceId: string, doneKeys: Set<string>): { date: string; item: string }[] {
  const out: { date: string; item: string }[] = [];
  for (const k of doneKeys) {
    let parsed;
    try {
      parsed = parseKey(k);
    } catch {
      continue;
    }
    if (parsed.sourceId !== sourceId || parsed.itemKey.includes(":")) continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey))
      out.push({ date: parsed.occurrenceKey, item: parsed.itemKey });
  }
  return out;
}

/** Dias de treino da rotação (0=dom..6=sáb), `null` = todo dia (#90 C1). Só vale no modo sequência:
 *  a ordem A→B→C continua avançando por sessão concluída; nos outros dias o Hoje não cobra treino. */
export function workoutTrainingDays(source: Source): number[] | null {
  const raw = source.config.training_days;
  if (!Array.isArray(raw)) return null;
  const days = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
  return days.length > 0 && days.length < 7 ? days : null;
}

/** Nº de sessões (datas concluídas) ANTES de `date` — o ponteiro da rotação no modo sequência. */
export function completedSessionsBefore(sourceId: string, doneKeys: Set<string>, date: Date): number {
  const today = isoDate(date);
  let n = 0;
  for (const d of completedDates(sourceId, doneKeys)) if (d < today) n++;
  return n;
}

export interface WorkoutRotationAnchor {
  date: string;
  item_id: string;
  /** Se o dia já tinha uma sessão concluída quando a pessoa redefiniu a volta, ela pertence ao
   * estado anterior e não deve avançar imediatamente o novo ponto de partida. */
  completed_on_date: boolean;
  /** Presente nas âncoras de "mais um treino hoje" (#90 C2): as sessões já feitas no dia. A partir
   *  dessa âncora a volta avança por SESSÃO concluída, não por dia, e duas no mesmo dia contam duas.
   *  Âncoras sem o campo seguem a regra por dia, então o histórico existente não se desloca. */
  done_items?: string[];
}

function rotationAnchor(source: Source): WorkoutRotationAnchor | null {
  const raw = source.config.rotation_anchor;
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null;
  if (typeof value.item_id !== "string" || !value.item_id) return null;
  const done = Array.isArray(value.done_items)
    ? value.done_items.filter((id): id is string => typeof id === "string")
    : null;
  return {
    date: value.date,
    item_id: value.item_id,
    completed_on_date: value.completed_on_date === true,
    ...(done ? { done_items: done } : {}),
  };
}

/** Snapshot estreito usado pelo botão “tornar atual”. Não cria conclusão nem reescreve histórico. */
export function makeWorkoutRotationAnchor(
  sourceId: string,
  doneKeys: Set<string>,
  date: Date,
  itemId: string,
): WorkoutRotationAnchor {
  const iso = isoDate(date);
  return { date: iso, item_id: itemId, completed_on_date: completedDates(sourceId, doneKeys).has(iso) };
}

/** "Mais um treino hoje" (#90 C2): a próxima sessão vira a atual hoje, e as já feitas no dia ficam
 *  registradas na âncora para que a seguinte conte por sessão. Não cria conclusão. */
export function makeSameDaySessionAnchor(
  sourceId: string,
  doneKeys: Set<string>,
  date: Date,
  itemId: string,
): WorkoutRotationAnchor {
  const iso = isoDate(date);
  const doneToday = completedSessions(sourceId, doneKeys)
    .filter((s) => s.date === iso)
    .map((s) => s.item);
  return { date: iso, item_id: itemId, completed_on_date: doneToday.length > 0, done_items: [...new Set(doneToday)] };
}

/** Índice atual da volta em sequência. Sem âncora, preserva exatamente a regra histórica. Uma
 * âncora válida faz a sessão escolhida ser a atual naquele dia e conta apenas conclusões novas a
 * partir dali; retro-marcar dias mais antigos não desloca novamente a volta redefinida. */
export function workoutSequenceIndex(source: Source, items: SourceItem[], doneKeys: Set<string>, date: Date): number {
  const vis = visibleWorkouts(items);
  if (vis.length === 0) return 0;
  const legacy = completedSessionsBefore(source.id, doneKeys, date) % vis.length;
  const anchor = rotationAnchor(source);
  const target = isoDate(date);
  if (!anchor || target < anchor.date) return legacy;
  const anchorIndex = vis.findIndex((item) => item.id === anchor.item_id);
  if (anchorIndex < 0) return legacy;

  if (anchor.done_items) {
    // Por sessão: no dia da âncora, só as que não estavam feitas; depois dele, todas. As do próprio
    // dia consultado não avançam (o dia mostra a sessão da vez, feita ou não).
    let advances = 0;
    for (const session of completedSessions(source.id, doneKeys)) {
      if (session.date >= target) continue;
      if (session.date > anchor.date || (session.date === anchor.date && !anchor.done_items.includes(session.item)))
        advances++;
    }
    return (anchorIndex + advances) % vis.length;
  }
  const completed = completedDates(source.id, doneKeys);
  let advances = target > anchor.date && completed.has(anchor.date) && !anchor.completed_on_date ? 1 : 0;
  for (const day of completed) if (day > anchor.date && day < target) advances++;
  return (anchorIndex + advances) % vis.length;
}

export interface WorkoutLine {
  item: SourceItem;
  index: number; // posição na rotação (0-based) → letra
  letter: string; // "A", "B"…
  source_key: string; // chave de conclusão (granularidade date)
  done: boolean;
}

/**
 * Treino(s) de UMA fonte workout para `date`, já com chave + estado:
 *   • sequence → SEMPRE 1 (o próximo da rotação); marcar avança a volta no dia seguinte.
 *   • fixed    → os treinos cujo dow casa com o dia; vazio = descanso.
 */
export function workoutForDate(source: Source, items: SourceItem[], doneKeys: Set<string>, date: Date): WorkoutLine[] {
  if (source.hidden) return [];
  const vis = visibleWorkouts(items);
  if (vis.length === 0) return [];
  const occ = isoDate(date);

  const lineFor = (it: SourceItem, index: number): WorkoutLine => {
    const key = sourceKey(source.id, occ, it.id);
    return { item: it, index, letter: workoutLetter(it, index), source_key: key, done: doneKeys.has(key) };
  };

  if (workoutMode(source) === "fixed") {
    const dow = date.getDay();
    return vis.filter((it) => workoutDows(it).includes(dow)).map((it) => lineFor(it, vis.indexOf(it)));
  }

  // sequência: o próximo da rotação; fora dos dias de treino, só aparece se já foi feito (#90 C1)
  const index = workoutSequenceIndex(source, items, doneKeys, date);
  const line = lineFor(vis[index]!, index);
  const days = workoutTrainingDays(source);
  if (days && !days.includes(date.getDay()) && !line.done) return [];
  return [line];
}

// ─────────────────────────────────────────────────────────────────────────────
// EXERCÍCIOS DENTRO DE UMA SESSÃO (Fase B, nível especialista). Moram no payload da sessão
// (`payload.entries[]`, aditivo — nenhuma tabela/coluna nova). Cada série marcada é uma chave de
// conclusão PRÓPRIA com itemKey composto `sessionId:exId:sN` (não conta como "sessão do dia" — ver
// completedDates). A carga vai pra item_flags (valor, não conclusão). Progresso é DERIVADO.
// ─────────────────────────────────────────────────────────────────────────────

/** Um exercício de uma sessão (dado do usuário — verbatim, §8). `id` é ESTÁVEL (base do itemKey). */
export interface WorkoutEntry {
  id: string;
  order?: number;
  name: string;
  target?: string;
  sets: number;
  repMin?: number;
  repMax?: number;
  restSec?: number;
  rir?: number;
  load?: number;
  unit?: string;
  cue?: string;
  alt?: string;
}

/** Lê os exercícios de uma sessão (payload.entries), ordenados e saneados. Tolerante a lixo. */
export function sessionEntries(item: SourceItem): WorkoutEntry[] {
  const raw = (item.payload as { entries?: unknown }).entries;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (e): e is WorkoutEntry =>
        !!e &&
        typeof e === "object" &&
        typeof (e as WorkoutEntry).id === "string" &&
        typeof (e as WorkoutEntry).name === "string",
    )
    .map((e, i) => ({
      ...e,
      sets: Math.max(1, Math.min(12, Math.round(Number(e.sets) || 1))),
      order: typeof e.order === "number" ? e.order : i,
    }))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Chave de conclusão de UMA série. itemKey composto `sessionId:exId:sN` (usa `:`, nunca `|`). */
export function setKey(sourceId: string, occ: string, sessionId: string, exId: string, setIndex: number): string {
  return sourceKey(sourceId, occ, `${sessionId}:${exId}:s${setIndex}`);
}

/** source_key da CARGA de um exercício num dia (usada com item_flags, flag "load"). Sem `:sN`. */
export function loadKey(sourceId: string, occ: string, sessionId: string, exId: string): string {
  return sourceKey(sourceId, occ, `${sessionId}:${exId}`);
}

/** Séries marcadas de UM exercício no dia (pra saber se o card está "completo"). */
export function entryDoneCount(
  sourceId: string,
  occ: string,
  sessionId: string,
  entry: WorkoutEntry,
  doneKeys: Set<string>,
): number {
  let n = 0;
  for (let j = 0; j < entry.sets; j++) if (doneKeys.has(setKey(sourceId, occ, sessionId, entry.id, j))) n++;
  return n;
}

/** Progresso DERIVADO X/Y de uma sessão num dia: Y = Σ séries; X = séries marcadas. Nunca placar. */
export function sessionProgress(
  sourceId: string,
  occ: string,
  sessionId: string,
  entries: WorkoutEntry[],
  doneKeys: Set<string>,
): { done: number; total: number } {
  let done = 0,
    total = 0;
  for (const e of entries) {
    total += e.sets;
    done += entryDoneCount(sourceId, occ, sessionId, e, doneKeys);
  }
  return { done, total };
}

/** "Da última vez": a ocorrência ANTERIOR (data < occToday) em que ESTE exercício teve CARGA
 *  registrada — a carga (item_flags, flag "load", a MESMA que a sessão grava via loadKey) e quantas
 *  séries foram feitas naquele dia (derivado do completion_log — espelho, §1). É INFORMAÇÃO, nunca
 *  meta: sem seta, sem "supere-se", sem cor de progresso. `null` quando nunca houve carga (aí o card
 *  não sussurra nada). `reps` fica OPCIONAL, pronto pra quando/se as repetições por série passarem a
 *  ser gravadas (hoje o app não grava reps por ocorrência → o whisper mostra só a carga). */
export interface LastEntryLog {
  occ: string;
  load: string;
  sets: number;
  reps?: string;
}
export function lastEntryLog(
  sourceId: string,
  occToday: string,
  sessionId: string,
  entry: WorkoutEntry,
  flags: Map<string, Map<string, string | null>> | undefined,
  doneKeys: Set<string>,
): LastEntryLog | null {
  if (!flags) return null;
  const wantItem = `${sessionId}:${entry.id}`; // itemKey da CARGA (loadKey, sem `:sN`)
  let best: { occ: string; load: string; reps?: string } | null = null;
  for (const [key, inner] of flags) {
    let parsed;
    try {
      parsed = parseKey(key);
    } catch {
      continue;
    }
    if (parsed.sourceId !== sourceId) continue;
    if (parsed.itemKey !== wantItem) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey)) continue;
    if (parsed.occurrenceKey >= occToday) continue; // só o passado (hoje não é "da última vez")
    const load = inner.get("load");
    if (load == null || !load.trim()) continue;
    if (!best || parsed.occurrenceKey > best.occ) {
      best = { occ: parsed.occurrenceKey, load: load.trim(), reps: inner.get("reps")?.trim() || undefined };
    }
  }
  if (!best) return null;
  const sets = entryDoneCount(sourceId, best.occ, sessionId, entry, doneKeys);
  return { occ: best.occ, load: best.load, sets, reps: best.reps };
}

// SUGESTÕES-FANTASMA pra sessão de academia VAZIA (padrão autocomplete: aceita por cima ou ignora,
// nada pra apagar — [[eutimea-empty-ghost]]). Escolhe uma família de exercícios pelas palavras da
// sessão (título+foco). NUNCA semeadas — só aparecem cinza no vazio, viram entry real ao tocar.
const EX_SUGGESTIONS: Record<string, Record<string, string[]>> = {
  pt: {
    push: ["Supino reto", "Desenvolvimento", "Elevação lateral", "Tríceps na polia"],
    pull: ["Puxada frontal", "Remada baixa", "Rosca direta", "Face pull"],
    legs: ["Agachamento", "Leg press", "Mesa flexora", "Panturrilha em pé"],
    upper: ["Supino reto", "Puxada frontal", "Desenvolvimento", "Rosca direta"],
    default: ["Supino reto", "Agachamento", "Puxada frontal", "Desenvolvimento"],
  },
  en: {
    push: ["Bench press", "Overhead press", "Lateral raise", "Triceps pushdown"],
    pull: ["Lat pulldown", "Seated row", "Barbell curl", "Face pull"],
    legs: ["Squat", "Leg press", "Leg curl", "Standing calf raise"],
    upper: ["Bench press", "Lat pulldown", "Overhead press", "Barbell curl"],
    default: ["Bench press", "Squat", "Lat pulldown", "Overhead press"],
  },
  es: {
    push: ["Press banca", "Press militar", "Elevación lateral", "Tríceps en polea"],
    pull: ["Jalón al pecho", "Remo sentado", "Curl con barra", "Face pull"],
    legs: ["Sentadilla", "Prensa", "Curl femoral", "Pantorrilla de pie"],
    upper: ["Press banca", "Jalón al pecho", "Press militar", "Curl con barra"],
    default: ["Press banca", "Sentadilla", "Jalón al pecho", "Press militar"],
  },
};

/** Sugestões-fantasma pra uma sessão de academia — só quando o NOME/FOCO que a PESSOA deu casa com
 * uma família conhecida (empurrar/puxar/pernas/superior). Sessão sem nome, ou nome que não casa,
 * NÃO recebe recomendação: o app nunca chuta exercício num vazio (a pessoa monta o dela). Isso é o
 * fantasma-autocomplete respondendo ao que o usuário escreveu — nunca prescrição não-solicitada. */
export function suggestedExercises(
  item: { title: string; payload: Record<string, unknown> },
  locale: string | null | undefined,
): string[] {
  const focus = typeof item.payload.focus === "string" ? item.payload.focus : "";
  const hay = `${item.title} ${focus}`.trim().toLowerCase();
  if (!hay) return []; // sessão sem nome/foco → nenhuma recomendação
  const base = (locale ?? "en").slice(0, 2).toLowerCase();
  const pack = EX_SUGGESTIONS[base] ?? EX_SUGGESTIONS.en;
  const has = (...ws: string[]) => ws.some((w) => hay.includes(w));
  if (has("empurr", "push", "peito", "chest", "pecho", "ombro", "shoulder", "hombro", "tríceps", "triceps"))
    return pack.push;
  if (has("puxar", "pull", "costas", "back", "espalda", "bíceps", "biceps", "dorsal")) return pack.pull;
  if (has("perna", "leg", "pierna", "quadr", "quad", "glúteo", "gluteo", "inferior", "lower")) return pack.legs;
  if (has("superior", "upper")) return pack.upper;
  return []; // nome dado mas sem família reconhecida → também nada (nunca o "default" chutado)
}

/** Prescrição legível "4 × 6–8" (ou "4 × 8" no fixo). Dado, não localizado. */
export function prescription(e: WorkoutEntry): string {
  const reps =
    e.repMin != null && e.repMax != null && e.repMin !== e.repMax
      ? `${e.repMin}–${e.repMax}`
      : String(e.repMax ?? e.repMin ?? "");
  return reps ? `${e.sets} × ${reps}` : String(e.sets);
}

/** A rotação inteira (ordem A,B,C…) — para a página da fonte exibir a volta e marcar o próximo. */
export function workoutRotation(items: SourceItem[]): WorkoutLine[] {
  return visibleWorkouts(items).map((it, index) => ({
    item: it,
    index,
    letter: workoutLetter(it, index),
    source_key: "",
    done: false,
  }));
}

/** True se a fonte workout contribui com algum card pro Today na data dada. */
export function workoutAppearsToday(source: Source, items: SourceItem[], doneKeys: Set<string>, date: Date): boolean {
  return workoutForDate(source, items, doneKeys, date).length > 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// SETUP GUIADO — "como você treina?" (modalidade → divisão).
//
// O usuário escolhe a MODALIDADE (academia / corrida / outra). Na academia escolhe a
// DIVISÃO. Cada escolha SEMEIA as sessões (itens do workout) com nomes sensatos e seta a
// config (sequence com N sessões, ou dias fixos). Tudo vira DADO editável depois.
//
// Os RÓTULOS do setup (as opções) são CHROME → i18n no client. Os NOMES SEMEADOS das
// sessões são DADO no idioma do usuário (CONTRACTS §8): escolhidos aqui pelo locale no
// momento do setup e gravados VERBATIM — nunca re-traduzidos depois. Mesmo pacto do
// STARTER_POOL / DEFAULT_AREAS (shared/templates.ts).
// ─────────────────────────────────────────────────────────────────────────────

/** Modalidade da primeira tela do setup. */
export type WorkoutModality = "gym" | "running" | "swimming" | "cycling" | "team" | "other";
/**
 * Divisão da academia (2ª tela) — uma ESCADA ÚNICA por número de sessões, sem duplicação: a
 * escolha é "quantas sessões" (as letras). O FOCO de cada sessão (superior/empurrar/pernas…) é
 * um NOME sugerido e EDITÁVEL, não uma segunda família de escolha. "free" = a pessoa monta do
 * zero. (Antes havia "upperlower" ≡ AB e "ppl" ≡ ABC como famílias à parte — redundância que
 * paralisava o iniciante; viraram os degraus AB e ABC.)
 */
export type WorkoutDivision = "fullbody" | "ab" | "abc" | "abcd" | "abcde" | "free";
/** O que o setup pode semear: um degrau da escada de academia OU uma modalidade simples. */
export type WorkoutSetupKind = WorkoutDivision | "running" | "swimming" | "cycling" | "team" | "other";

/** Uma sessão semeada (dado no idioma do usuário). `dow` só é usado no modo fixo. */
export interface WorkoutSeedSession {
  title: string;
  focus?: string;
  dow?: number[];
}
export interface WorkoutSeed {
  mode: WorkoutMode;
  modality?: string;
  sessions: WorkoutSeedSession[];
}

/** Modalidade (config.modality) por escolha do setup — decide o REGISTRO (gym=séries/carga,
 * running=distância/tempo/ritmo…). Os degraus de academia são todos "gym". */
const GYM_DIVISIONS = new Set<string>(["fullbody", "ab", "abc", "abcd", "abcde", "free"]);
export function setupModality(kind: WorkoutSetupKind): string {
  return GYM_DIVISIONS.has(kind) ? "gym" : kind; // corrida/natação/ciclismo/coletivo/outro = a própria
}

/** Modalidade de uma fonte já existente (config.modality); "gym" é o padrão retrocompatível. */
export function sourceModality(source: Source): string {
  const m = source.config.modality;
  return typeof m === "string" && m ? m : "gym";
}

/** Ritmo min/km a partir de distância (km) e tempo (min) — derivado, "m:ss /km". Só corrida: ver
 * speedKmH (ciclismo) e pacePer100m (natação) — cada modalidade lê o esforço na unidade certa. */
export function pacePerKm(distKm: number, timeMin: number): string {
  if (!(distKm > 0) || !(timeMin > 0)) return "";
  const secPerKm = Math.round((timeMin * 60) / distKm);
  return `${Math.floor(secPerKm / 60)}:${String(secPerKm % 60).padStart(2, "0")}`;
}

/** Velocidade km/h a partir de distância (km) e tempo (min) — derivada, 1 casa decimal formatada no
 * locale do usuário (Intl/toLocaleString, ex. "30.0" en / "30,0" pt-BR). Ciclismo mostra ISTO, nunca
 * min/km — nenhum ciclista lê o esforço do pedal em ritmo (achado do painel de treinadores, TR1). */
export function speedKmH(distKm: number, timeMin: number, locale?: string | null): string {
  if (!(distKm > 0) || !(timeMin > 0)) return "";
  const kmh = distKm / (timeMin / 60);
  return kmh.toLocaleString(locale ?? undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Ritmo por 100m a partir de distância (m) e tempo (min) — derivado, "m:ss /100m". Natação se mede
 * em metros e o ritmo de referência da piscina é por 100m, não por km (TR2). */
export function pacePer100m(distM: number, timeMin: number): string {
  if (!(distM > 0) || !(timeMin > 0)) return "";
  const secPer100 = Math.round((timeMin * 60) / (distM / 100));
  return `${Math.floor(secPer100 / 60)}:${String(secPer100 % 60).padStart(2, "0")}`;
}

// STRUCTURE-ONLY — o setup semeia o ESQUELETO, nunca o conteúdo. A alma do app: ele não prescreve
// treino ([[eutimea-empty-ghost]] — nunca semear valores reais). Cada escolha define só quantas
// sessões (as letras A, B, C…), o modo (rotação vs. dias fixos) e um dia-da-semana padrão no modo
// fixo (editável). As sessões nascem SEM NOME e SEM FOCO: quem treina nomeia cada uma — o "push
// pull A / leg day" é dele, não do app (que antes chutava "Peito/Costas/Pernas" e ainda se
// contradizia: tríceps no peito E nos braços). Sem conteúdo pra localizar, o catálogo é único.
const emptySessions = (n: number): WorkoutSeedSession[] => Array.from({ length: n }, () => ({ title: "" }));
const fixedDays = (...dows: number[]): WorkoutSeedSession[] => dows.map((d) => ({ title: "", dow: [d] }));

const SEEDS: Record<WorkoutSetupKind, WorkoutSeed> = {
  // academia: a escada é PURA CONTAGEM de sessões (as letras). Nenhum músculo prescrito.
  fullbody: { mode: "fixed", sessions: [{ title: "", dow: [1, 3, 5] }] },
  ab: { mode: "sequence", sessions: emptySessions(2) },
  abc: { mode: "sequence", sessions: emptySessions(3) },
  abcd: { mode: "sequence", sessions: emptySessions(4) },
  abcde: { mode: "sequence", sessions: emptySessions(5) },
  free: { mode: "sequence", sessions: [] },
  // fora da academia: dias fixos padrão (ter/qui/dom), editáveis; sessões sem nome, você nomeia.
  running: { mode: "fixed", sessions: fixedDays(2, 4, 0) },
  swimming: { mode: "fixed", sessions: fixedDays(2, 4, 0) },
  cycling: { mode: "fixed", sessions: fixedDays(2, 4, 0) },
  team: { mode: "sequence", sessions: emptySessions(2) },
  other: { mode: "sequence", sessions: emptySessions(1) },
};

/**
 * O esqueleto de uma escolha do setup: só estrutura (nº de sessões + modo + dias). As sessões
 * nascem sem nome — quem treina nomeia cada uma. Locale não importa mais (não há conteúdo a
 * traduzir); o parâmetro fica pra não quebrar a chamada, mas é ignorado.
 */
export function workoutSeed(kind: WorkoutSetupKind, _locale?: string | null): WorkoutSeed {
  return { ...SEEDS[kind], modality: setupModality(kind) };
}

// ─────────────────────────────────────────────────────────────────────────────
// MUDAR DIVISÃO — trocar Corpo inteiro↔AB↔ABC↔ABCD↔ABCDE↔Livre SEM recriar a fonte (N28). O autor
// pediu: hoje a divisão só se escolhe no setup do treino recém-nascido; depois, trocar de AB pra
// ABC obrigava a recriar a fonte e APAGAR a antiga (perdendo carga e histórico). Aqui a troca vira
// escolha DENTRO da fonte, e é NÃO-DESTRUTIVA — reusa o mesmo `workoutSeed` por merge, nunca replace:
//   • AUMENTAR → revela de volta as sessões que estavam recolhidas; só cria sessões NOVAS e vazias
//     se ainda faltarem. Ids, carga (item_flags) e histórico (completion_log) das que voltam ficam
//     INTACTOS — o app não prescreve nada de novo, só reabre o que já existia.
//   • DIMINUIR → recolhe (hidden=1) as sessões extras além do alvo. NUNCA deleta (completion_log
//     nunca se apaga, CONTRACTS §1) — voltam iguais se trocar de novo. A rotação `sequence` e as
//     letras derivam da POSIÇÃO das VISÍVEIS (visibleWorkouts filtra hidden), então A→B→C vira A→B
//     sozinho ao recolher C — sem cursor mutável a consertar.
//   • LIVRE → não mexe nas sessões; só solta o modo pra sequência (sem contagem prescrita).
// A ordem por `position` decide quem sobrevive: as PRIMEIRAS N ficam visíveis, o resto recolhe.
// ─────────────────────────────────────────────────────────────────────────────

/** Nº de sessões que uma divisão prescreve (Corpo inteiro=1 … ABCDE=5). "Livre" não prende
 *  contagem → null: as sessões ficam como estão (Livre só solta o modo pra sequência). */
export function divisionCount(kind: WorkoutDivision): number | null {
  switch (kind) {
    case "fullbody":
      return 1;
    case "ab":
      return 2;
    case "abc":
      return 3;
    case "abcd":
      return 4;
    case "abcde":
      return 5;
    case "free":
      return null;
  }
}

/** Qual degrau da escada casa com o estado ATUAL (pra marcar "· atual" ao reabrir a escada). Fixo +
 *  1 sessão = corpo inteiro; sequência + 2..5 = AB..ABCDE; qualquer outro arranjo = Livre (sem
 *  degrau prescrito — ex.: fixo com vários dias, ou sequência com 1/6+ sessões). */
export function currentDivision(mode: WorkoutMode, visibleCount: number): WorkoutDivision {
  if (mode === "fixed") return visibleCount === 1 ? "fullbody" : "free";
  switch (visibleCount) {
    case 2:
      return "ab";
    case 3:
      return "abc";
    case 4:
      return "abcd";
    case 5:
      return "abcde";
    default:
      return "free";
  }
}

/** O plano NÃO-DESTRUTIVO de uma troca de divisão — listas estreitas que o cliente aplica com as
 *  mutações que já existem (revelar/recolher item + trocar o modo da fonte). */
export interface DivisionChangePlan {
  /** modo da divisão-alvo (fixo no corpo inteiro; sequência no resto). */
  mode: WorkoutMode;
  /** ids de sessões RECOLHIDAS a revelar de volta (restore), na ordem de posição. */
  unhide: string[];
  /** ids de sessões VISÍVEIS a recolher (as extras além do alvo). NUNCA apagadas. */
  hide: string[];
  /** sessões NOVAS e vazias a criar (só quando não há sessão recolhida o bastante pra revelar). */
  add: WorkoutSeedSession[];
  /** posição (0 = A) da primeira sessão de `add`, para o nome padrão "Treino <letra>". */
  firstAddIndex: number;
  /** dias-da-semana a dar a uma sessão que SOBREVIVE mas ainda não tem dia, quando a divisão-alvo é
   *  FIXA (só corpo inteiro): sem isso a sessão herdada de um modo em sequência ficaria sem `dow` e
   *  NUNCA apareceria na semana fixa (a fonte viraria "descanso" todo dia). Preserva o resto do
   *  payload (carga/foco/exercícios) — o cliente faz merge. Vazio quando o alvo é sequência. */
  setDow: { id: string; dow: number[] }[];
}

/**
 * Calcula o merge pra trocar a divisão de um treino (Corpo inteiro↔AB↔…↔Livre) sem recriar a fonte.
 * PURO e derivado de `items` (todas as sessões, incluindo as ocultas — o GET /sources devolve os
 * hidden justamente pra isso). Ver o bloco acima pra a semântica; prova em tests/workout.test.ts.
 */
export function planDivisionChange(kind: WorkoutDivision, items: SourceItem[]): DivisionChangePlan {
  const seed = workoutSeed(kind);
  const target = divisionCount(kind);
  const sorted = [...items].sort((a, b) => a.position - b.position);

  if (target == null) {
    // Livre: as sessões ficam como estão — só solta o modo pra sequência.
    return { mode: seed.mode, unhide: [], hide: [], add: [], setDow: [], firstAddIndex: sorted.length };
  }

  const survivors = sorted.slice(0, target); // as PRIMEIRAS N (por posição) → visíveis
  const extras = sorted.slice(target); //       além de N → recolhidas
  const unhide = survivors.filter((i) => i.hidden).map((i) => i.id); // reabre as que estavam ocultas
  const hide = extras.filter((i) => !i.hidden).map((i) => i.id); //      recolhe as visíveis extras
  // Só cria sessão nova pra o que ainda faltar depois de reabrir as recolhidas. Herda a FORMA do
  // seed (ex.: o dow do corpo inteiro); nasce vazia — quem treina nomeia (nunca o app, §empty-ghost).
  const missing = Math.max(0, target - sorted.length);
  const add: WorkoutSeedSession[] = [];
  for (let i = 0; i < missing; i++) add.push(seed.sessions[sorted.length + i] ?? { title: "" });
  const firstAddIndex = sorted.length;
  // Alvo FIXO (corpo inteiro): uma sessão que sobrevive vinda de um modo em sequência não tem `dow`
  // e sumiria da semana fixa. Dá a ela os dias do seed (editáveis) SEM tocar em nada mais do payload.
  // Quem já tem dia (ex.: voltou de um corpo-inteiro anterior) fica com o SEU dia — não sobrescreve.
  const setDow: { id: string; dow: number[] }[] = [];
  if (seed.mode === "fixed") {
    survivors.forEach((it, i) => {
      if (workoutDows(it).length === 0) {
        const dow = seed.sessions[i]?.dow;
        if (dow && dow.length) setDow.push({ id: it.id, dow });
      }
    });
  }
  return { mode: seed.mode, unhide, hide, add, setDow, firstAddIndex };
}

// ── FICHA EXECUTADA (histórico imutável) ───────────────────────────────────────────────────────
// Concluir a sessão grava, uma vez por dia, o que estava na ficha naquele dia: uma flag `sheet` por
// exercício, na chave do exercício no dia (`loadKey`). O resumo e o histórico daquele dia passam a
// ler essa foto; editar ou apagar exercícios depois não reescreve o passado. Mesmo nível de
// cifra da ficha (payload.entries) e mesma sincronização offline das cargas (flags do treino).
// Dias concluídos antes desta regra não têm foto: continuam lidos da ficha atual.
export const SHEET_FLAG = "sheet";
const FLAG_VALUE_MAX = 256;

export interface ExecutedEntry {
  id: string;
  order: number;
  name: string;
  sets: number;
  repMin?: number;
  repMax?: number;
  unit?: string;
}

/** O valor da flag `sheet` de um exercício (cabe nos 256 do schema: o nome encolhe se preciso). */
export function encodeExecutedEntry(entry: WorkoutEntry, order: number): string {
  const base = {
    o: order,
    s: entry.sets,
    ...(entry.repMin != null ? { a: entry.repMin } : {}),
    ...(entry.repMax != null ? { b: entry.repMax } : {}),
    ...(entry.unit ? { u: entry.unit.slice(0, 12) } : {}),
  };
  let name = entry.name;
  let value = JSON.stringify({ ...base, n: name });
  while (value.length > FLAG_VALUE_MAX && name.length > 0) {
    name = name.slice(0, Math.max(0, name.length - (value.length - FLAG_VALUE_MAX) - 1));
    value = JSON.stringify({ ...base, n: name });
  }
  return value;
}

/** A ficha executada de uma sessão num dia, lida das flags; null quando o dia não tem foto. */
export function executedSheet(
  sourceId: string,
  occ: string,
  sessionId: string,
  flags: Map<string, Map<string, string | null>> | undefined,
): ExecutedEntry[] | null {
  if (!flags) return null;
  const prefix = `${sourceId}|${occ}|${sessionId}:`;
  const out: ExecutedEntry[] = [];
  for (const [key, inner] of flags) {
    if (!key.startsWith(prefix)) continue;
    const exId = key.slice(prefix.length);
    if (!exId || exId.includes(":")) continue; // chave de série, não de exercício
    const raw = inner.get(SHEET_FLAG);
    if (!raw) continue;
    try {
      const v = JSON.parse(raw) as { o?: unknown; n?: unknown; s?: unknown; a?: unknown; b?: unknown; u?: unknown };
      if (typeof v.n !== "string" || typeof v.s !== "number") continue;
      out.push({
        id: exId,
        order: typeof v.o === "number" ? v.o : out.length,
        name: v.n,
        sets: v.s,
        ...(typeof v.a === "number" ? { repMin: v.a } : {}),
        ...(typeof v.b === "number" ? { repMax: v.b } : {}),
        ...(typeof v.u === "string" ? { unit: v.u } : {}),
      });
    } catch {
      /* valor corrompido: ignora só este exercício */
    }
  }
  return out.length ? out.sort((x, y) => x.order - y.order) : null;
}
