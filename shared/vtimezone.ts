// shared/vtimezone.ts — bloco VTIMEZONE (RFC 5545 §3.2.19) para o export de ICS.
//
// A RFC exige que todo TZID usado num evento venha acompanhado de um componente VTIMEZONE
// descrevendo as regras daquele fuso — não existe "referencia o nome IANA e o cliente resolve".
// Sem o bloco, um cliente estrito cai em UTC e a hora do evento erra em silêncio.
//
// O runtime do Workers (workerd) tem `Intl` com dados IANA completos, mas não expõe o tzdata
// bruto: não dá pra ler as regras de transição de um arquivo. A técnica aqui é a mesma de
// shared/zonedTime.ts — descobrir o offset de um fuso num instante formatando esse instante
// NAQUELE fuso via `Intl` e comparando com o UTC correspondente — só que agora varrendo um
// intervalo de anos pra achar as próprias viradas de horário de verão. A função de offset é
// duplicada aqui (não importada de zonedTime.ts) de propósito: aquele arquivo pode estar sendo
// mexido em paralelo, e um import cruzado criaria acoplamento e risco de colisão sem necessidade.

import { isValidTimeZone } from "./region";

// Construir um `Intl.DateTimeFormat` é MUITO mais caro que usá-lo, e a varredura diária faz
// milhares de leituras de offset por zona. Sem este cache, um export de poucos anos gastava
// centenas de milissegundos só recriando formatador — por isso o formatador é por fuso, não por
// chamada. O Map vive no isolate e some com ele; a chave é o nome IANA, que já veio validado.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function partsAt(epochMs: number, timeZone: string) {
  const parts = formatterFor(timeZone).formatToParts(new Date(epochMs));
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
}

/** Offset do fuso naquele instante, em minutos (leste positivo). */
function offsetMinutesAt(epochMs: number, timeZone: string): number {
  const p = partsAt(epochMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - epochMs) / 60_000);
}

// Hora de parede no formato que DTSTART/RDATE exigem dentro de VTIMEZONE: `YYYYMMDDTHHMMSS`,
// sem `Z` e sem `TZID`.
//
// O offset usado é o de PARTIDA (`TZOFFSETFROM`), não o de chegada. É o ponto sutil da §3.6.5:
// a observância descreve a virada vista de ANTES dela. Em Nova York o relógio marca 2h (EST) e
// pula pras 3h (EDT) — o padrão, que o Google e a Apple emitem, é `DTSTART:...T020000`. Formatar
// o instante da transição pelo próprio fuso devolveria as 3h e deslocaria a observância uma hora,
// errando qualquer evento marcado dentro dessa janela.
function wallStamp(epochMs: number, offsetMinutes: number): string {
  const wall = new Date(epochMs + offsetMinutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${wall.getUTCFullYear()}${pad(wall.getUTCMonth() + 1)}${pad(wall.getUTCDate())}` +
    `T${pad(wall.getUTCHours())}${pad(wall.getUTCMinutes())}${pad(wall.getUTCSeconds())}`
  );
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
}

// TZNAME é opcional na RFC — se o runtime não souber dar um nome útil pro instante, a linha
// simplesmente não sai (regra 6 do pedido). `shortOffset` sempre existe pra qualquer fuso válido
// (ao contrário de `short`, que só tem abreviação nomeada onde o ICU carrega uma).
function shortName(epochMs: number, timeZone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "shortOffset" }).formatToParts(
      new Date(epochMs),
    );
    return parts.find((p) => p.type === "timeZoneName")?.value ?? null;
  } catch {
    return null;
  }
}

interface Transition {
  epochMs: number;
  fromOffset: number;
  toOffset: number;
}

const STEP_MS = 24 * 60 * 60 * 1000; // varredura diária — nenhum fuso real muda de offset duas vezes no mesmo dia
// Precisão de SEGUNDO, não de minuto: parando no minuto, a bisseção devolve o limite superior da
// janela (algo como 07:00:28) e o DTSTART sai com segundos de resíduo, quando toda transição real
// cai em minuto exato. São ~6 iterações a mais por virada, e viradas são um punhado por arquivo.
const SECOND_MS = 1_000;

// Sabendo que offset(lo) === fromOffset e offset(hi) !== fromOffset, encontra por bisseção o
// primeiro instante em que o offset novo já vale.
function bisectTransition(lo: number, hi: number, fromOffset: number, timeZone: string): number {
  while (hi - lo > SECOND_MS) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (offsetMinutesAt(mid, timeZone) === fromOffset) lo = mid;
    else hi = mid;
  }
  return hi;
}

function findTransitions(rangeStart: number, rangeEnd: number, timeZone: string): Transition[] {
  const transitions: Transition[] = [];
  let prevTime = rangeStart;
  let prevOffset = offsetMinutesAt(prevTime, timeZone);
  for (let t = rangeStart + STEP_MS; t <= rangeEnd; t += STEP_MS) {
    const offset = offsetMinutesAt(t, timeZone);
    if (offset !== prevOffset) {
      const at = bisectTransition(prevTime, t, prevOffset, timeZone);
      transitions.push({ epochMs: at, fromOffset: prevOffset, toOffset: offset });
    }
    prevTime = t;
    prevOffset = offset;
  }
  return transitions;
}

// Uma observância (STANDARD ou DAYLIGHT): DTSTART na primeira ocorrência, as demais em RDATE —
// nunca inferimos RRULE a partir das amostras (a RFC §3.6.5 aceita observância descrita só por
// RDATE, e regra de recorrência chutada a partir de datas observadas é onde esse tipo de código
// mais costuma errar, ex. em anos de transição de política de DST).
function observanceLines(
  kind: "STANDARD" | "DAYLIGHT",
  first: Transition,
  rest: Transition[],
  timeZone: string,
): string[] {
  const lines = [`BEGIN:${kind}`, `DTSTART:${wallStamp(first.epochMs, first.fromOffset)}`];
  if (rest.length) lines.push(`RDATE:${rest.map((t) => wallStamp(t.epochMs, t.fromOffset)).join(",")}`);
  lines.push(`TZOFFSETFROM:${formatOffset(first.fromOffset)}`, `TZOFFSETTO:${formatOffset(first.toOffset)}`);
  const name = shortName(first.epochMs, timeZone);
  if (name) lines.push(`TZNAME:${name}`);
  lines.push(`END:${kind}`);
  return lines;
}

/** Linhas de um componente VTIMEZONE cobrindo [fromYear, toYear]. `null` se o fuso for inválido. */
export function vtimezoneBlock(timeZone: string, fromYear: number, toYear: number): string[] | null {
  if (!isValidTimeZone(timeZone)) return null;

  const rangeStart = Date.UTC(fromYear, 0, 1, 0, 0, 0);
  const rangeEnd = Date.UTC(toYear + 1, 0, 1, 0, 0, 0);
  const transitions = findTransitions(rangeStart, rangeEnd, timeZone);

  const lines = ["BEGIN:VTIMEZONE", `TZID:${timeZone}`, `X-LIC-LOCATION:${timeZone}`];

  if (!transitions.length) {
    // Fuso sem virada no intervalo pedido (ex.: America/Sao_Paulo, sem horário de verão desde
    // 2019) — uma única observância STANDARD, TZOFFSETFROM igual a TZOFFSETTO.
    const offset = offsetMinutesAt(rangeStart, timeZone);
    lines.push(
      "BEGIN:STANDARD",
      `DTSTART:${wallStamp(rangeStart, offset)}`,
      `TZOFFSETFROM:${formatOffset(offset)}`,
      `TZOFFSETTO:${formatOffset(offset)}`,
    );
    const name = shortName(rangeStart, timeZone);
    if (name) lines.push(`TZNAME:${name}`);
    lines.push("END:STANDARD");
  } else {
    // Offset crescente = entrando em horário de verão; decrescente = voltando ao padrão. Cada
    // direção vira uma observância própria (regra 3 do pedido).
    const daylight = transitions.filter((t) => t.toOffset > t.fromOffset);
    const standard = transitions.filter((t) => t.toOffset < t.fromOffset);
    if (daylight.length) lines.push(...observanceLines("DAYLIGHT", daylight[0]!, daylight.slice(1), timeZone));
    if (standard.length) lines.push(...observanceLines("STANDARD", standard[0]!, standard.slice(1), timeZone));
  }

  lines.push("END:VTIMEZONE");
  return lines;
}
