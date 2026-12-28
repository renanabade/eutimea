// shared/ics.ts — leitura e escrita do subconjunto interoperável de iCalendar usado pela Agenda.
// A Agenda guarda tempo de parede local (CONTRACTS §7). Instantes UTC/TZID de um arquivo externo
// são convertidos para o fuso da conta; valores "flutuantes" continuam com a hora escrita no ICS.

import type { RecurrenceInput } from "./schemas";
import { formatRrule, parseRrule, type Recurrence } from "./recurrence";
import { ianaTimeZone } from "./windowsZones";
import type { RemindDays } from "./reminder";
import { vtimezoneBlock } from "./vtimezone";
import { addIsoDays, crossesMidnight, endDateOf } from "./eventTime";

export type IcsIssueCode =
  "missing_title" | "invalid_start" | "multi_day" | "unsupported_recurrence" | "moved_occurrence";

export interface IcsModification {
  original_date: string;
  /** Dia novo, quando a ocorrência foi movida (DTSTART diferente do RECURRENCE-ID). */
  date?: string;
  title: string;
  start_time: string | null;
  end_time: string | null;
  all_day: boolean;
  location: string | null;
}

export interface ParsedIcsEvent {
  id: string;
  uid: string;
  title: string;
  location: string | null;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: boolean;
  recurrence: RecurrenceInput | null;
  exclusions: string[];
  modifications: IcsModification[];
  issues: IcsIssueCode[];
  /** lembrete lido do VALARM, aproximado pra escolha mais próxima. null = o evento não tinha. */
  remind_days: RemindDays | null;
  /** STATUS:CANCELLED no mestre: a série inteira foi cancelada na origem. */
  cancelled?: true;
}

export interface IcsExportEvent {
  uid: string;
  title: string;
  location: string | null;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: boolean;
  recurrence: RecurrenceInput | null;
  exclusions?: string[];
  modifications?: IcsModification[];
  /** lembrete: antecedência em dias (VALARM/TRIGGER). Ausente/null = evento sem lembrete. */
  remind_days?: RemindDays | null;
  /**
   * Fuso IANA em que a hora foi escrita (`agenda_events.time_zone`). Ausente/null = o evento é
   * flutuante e sai sem TZID — o caso dos eventos legados, que o CONTRACTS §7 manda não
   * reinterpretar. Dia inteiro nunca leva fuso.
   */
  time_zone?: string | null;
}

// ---------------------------------------------------------------------------
// VALARM — o lembrete no formato que Google/Apple/Outlook falam entre si (RFC 5545).
//
// Guardar o lembrete como VALARM (e não numa extensão X- nossa) é o que faz ele SOBREVIVER à
// mudança de app: exporta daqui e o lembrete chega lá; volta de lá e chega aqui.
//
// O que NÃO atravessa: a hora do disparo. O eutimea manda o e-mail de manhã no fuso da conta,
// enquanto o TRIGGER do padrão é um deslocamento a partir do início do evento. Então o que
// viaja é a ANTECEDÊNCIA EM DIAS, e um alarme alheio de "15 minutos antes" chega aqui como
// "no dia" — a escolha mais próxima do que se pode honrar. Aproximar e dizer que aproxima é
// melhor do que fingir precisão que o produto não tem.
// ---------------------------------------------------------------------------

const DURATION_RE = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;

/** Segundos de antecedência de um TRIGGER. Negativo = DEPOIS do início (não vira lembrete). */
function triggerLeadSeconds(value: string): number | null {
  const m = DURATION_RE.exec(value.trim());
  if (!m) return null;
  const [, sign, w, d, h, min, s] = m;
  const total =
    Number(w ?? 0) * 604_800 +
    Number(d ?? 0) * 86_400 +
    Number(h ?? 0) * 3_600 +
    Number(min ?? 0) * 60 +
    Number(s ?? 0);
  // "-P1D" = um dia ANTES (antecedência positiva pra nós); "P1D" = depois do início.
  return sign === "-" ? total : -total;
}

/** TRIGGER → a escolha mais próxima que o produto oferece (0/1/2 dias), ou null se não serve. */
export function remindDaysFromTrigger(value: string | null | undefined): RemindDays | null {
  if (!value) return null;
  const lead = triggerLeadSeconds(value);
  if (lead === null || lead < 0) return null; // alarme depois do início: não é lembrete daqui
  if (lead < 12 * 3_600) return 0; // até 12 h antes ≈ "no dia"
  if (lead < 36 * 3_600) return 1;
  return 2; // qualquer coisa mais longe entra no maior que oferecemos
}

/** A antecedência escolhida no formato TRIGGER. "No dia" vira o gatilho do próprio início. */
export function triggerFromRemindDays(days: RemindDays): string {
  return days === 0 ? "-PT0S" : `-P${days}D`;
}

interface IcsProperty {
  name: string;
  params: Record<string, string>;
  value: string;
}

interface RawEvent {
  props: IcsProperty[];
  index: number;
}

function unfold(content: string): string[] {
  return content
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
}

function parseProperty(line: string): IcsProperty | null {
  let split = -1;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    if (line[i] === ":" && !quoted) {
      split = i;
      break;
    }
  }
  if (split < 1) return null;
  const left = line.slice(0, split).split(";");
  const params: Record<string, string> = {};
  for (const item of left.slice(1)) {
    const eq = item.indexOf("=");
    if (eq > 0) params[item.slice(0, eq).toUpperCase()] = item.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: left[0]!.toUpperCase(), params, value: line.slice(split + 1) };
}

function unescapeText(value: string): string {
  return value
    .replace(/\\[nN]/g, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

function prop(raw: RawEvent, name: string): IcsProperty | undefined {
  return raw.props.find((p) => p.name === name);
}

function props(raw: RawEvent, name: string): IcsProperty[] {
  return raw.props.filter((p) => p.name === name);
}

function compactDate(iso: string): string {
  return iso.replace(/-/g, "");
}
function compactDateTime(date: string, time: string): string {
  return `${compactDate(date)}T${time.replace(":", "")}00`;
}

function formattedParts(date: Date, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** Converte uma hora civil em `sourceZone` num instante. A iteração cobre offsets e horário de verão. */
function zonedLocalToInstant(y: number, mo: number, d: number, h: number, mi: number, sourceZone: string): Date {
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  let instant = wanted;
  for (let i = 0; i < 3; i++) {
    const got = formattedParts(new Date(instant), sourceZone);
    const [gy, gm, gd] = got.date.split("-").map(Number);
    const [gh, gmi] = got.time.split(":").map(Number);
    instant += wanted - Date.UTC(gy, gm - 1, gd, gh, gmi);
  }
  return new Date(instant);
}

function parseDateValue(
  p: IcsProperty | undefined,
  targetTimeZone: string,
): { date: string; time: string | null; allDay: boolean } | null {
  if (!p) return null;
  const raw = p.value.trim();
  const dateOnly = p.params.VALUE?.toUpperCase() === "DATE" || /^\d{8}$/.test(raw);
  if (dateOnly) {
    if (!/^\d{8}$/.test(raw)) return null;
    return { date: `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`, time: null, allDay: true };
  }
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(?:\d{2})?(Z)?$/.exec(raw);
  if (!match) return null;
  const [, ys, mos, ds, hs, mis, utc] = match;
  const y = Number(ys),
    mo = Number(mos),
    d = Number(ds),
    h = Number(hs),
    mi = Number(mis);
  if (utc) return { ...formattedParts(new Date(Date.UTC(y, mo - 1, d, h, mi)), targetTimeZone), allDay: false };
  const sourceZone = p.params.TZID ? ianaTimeZone(p.params.TZID) : undefined;
  if (sourceZone && sourceZone !== targetTimeZone) {
    try {
      return { ...formattedParts(zonedLocalToInstant(y, mo, d, h, mi, sourceZone), targetTimeZone), allDay: false };
    } catch {
      /* TZID desconhecido: preserva o tempo de parede abaixo. */
    }
  }
  return { date: `${ys}-${mos}-${ds}`, time: `${hs}:${mis}`, allDay: false };
}

function parseRecurrence(value: string | undefined): { recurrence: RecurrenceInput | null; supported: boolean } {
  if (!value) return { recurrence: null, supported: true };
  const { rule, supported } = parseRrule(value);
  return { recurrence: rule as RecurrenceInput | null, supported };
}

function rawEvents(content: string): RawEvent[] {
  const out: RawEvent[] = [];
  let current: IcsProperty[] | null = null;
  for (const line of unfold(content)) {
    if (line.toUpperCase() === "BEGIN:VEVENT") {
      current = [];
      continue;
    }
    if (line.toUpperCase() === "END:VEVENT") {
      if (current) out.push({ props: current, index: out.length });
      current = null;
      continue;
    }
    if (current) {
      const parsed = parseProperty(line);
      if (parsed) current.push(parsed);
    }
  }
  return out;
}

function baseFromRaw(raw: RawEvent, targetTimeZone: string): ParsedIcsEvent {
  const start = parseDateValue(prop(raw, "DTSTART"), targetTimeZone);
  const end = parseDateValue(prop(raw, "DTEND"), targetTimeZone);
  const title = unescapeText(prop(raw, "SUMMARY")?.value ?? "").trim();
  const location = unescapeText(prop(raw, "LOCATION")?.value ?? "").trim() || null;
  const uid = unescapeText(prop(raw, "UID")?.value ?? `eutimea-import-${raw.index}`).trim();
  const { recurrence, supported } = parseRecurrence(prop(raw, "RRULE")?.value);
  const issues: IcsIssueCode[] = [];
  if (!title) issues.push("missing_title");
  if (!start) issues.push("invalid_start");
  if (!supported) issues.push("unsupported_recurrence");
  // Um DTEND em outra data nem sempre é evento de vários dias. São DOIS casos legítimos:
  //   • dia inteiro, onde o DTEND do RFC é EXCLUSIVO (termina no dia seguinte por definição);
  //   • evento com horário que atravessa a meia-noite, ex. 23:00 → 00:30 do dia seguinte.
  // O resto continua fora: sem coluna de data-fim, o produto não representa mais que ~24h.
  if (start && end && end.date !== start.date) {
    const nextDay = end.date === addIsoDays(start.date, 1);
    const allDayRange = start.allDay && end.allDay && nextDay;
    const overnight = !start.allDay && nextDay && crossesMidnight(start.time, end.time);
    if (!allDayRange && !overnight) issues.push("multi_day");
  }
  const exclusions = props(raw, "EXDATE").flatMap((p) =>
    p.value
      .split(",")
      .map((value) => parseDateValue({ ...p, value }, targetTimeZone)?.date)
      .filter((v): v is string => Boolean(v)),
  );
  return {
    id: `event-${raw.index}`,
    uid,
    title,
    location,
    date: start?.date ?? "",
    start_time: start?.time ?? null,
    end_time: start?.allDay ? null : (end?.time ?? null),
    all_day: start?.allDay ?? false,
    recurrence,
    exclusions: [...new Set(exclusions)],
    modifications: [],
    issues,
    ...(prop(raw, "STATUS")?.value.toUpperCase() === "CANCELLED" ? { cancelled: true as const } : {}),
    // O leitor de VEVENT não abre sub-blocos, então as linhas do VALARM chegam como props do
    // próprio evento — o TRIGGER é achado direto. Só o PRIMEIRO conta: o produto tem um
    // lembrete por evento, e um .ics com três alarmes não vira três e-mails aqui.
    remind_days: remindDaysFromTrigger(prop(raw, "TRIGGER")?.value),
  };
}

export function parseIcs(content: string, targetTimeZone = "UTC"): { name: string | null; events: ParsedIcsEvent[] } {
  const all = rawEvents(content);
  const masters = all.filter((raw) => !prop(raw, "RECURRENCE-ID"));
  const overrides = all.filter((raw) => prop(raw, "RECURRENCE-ID"));
  const events = masters.map((raw) => baseFromRaw(raw, targetTimeZone));
  const byUid = new Map(events.map((event) => [event.uid, event]));
  for (const raw of overrides) {
    const uid = unescapeText(prop(raw, "UID")?.value ?? "").trim();
    const master = byUid.get(uid);
    const recurrenceId = parseDateValue(prop(raw, "RECURRENCE-ID"), targetTimeZone);
    if (!master || !recurrenceId) continue;
    if (prop(raw, "STATUS")?.value.toUpperCase() === "CANCELLED") {
      master.exclusions = [...new Set([...master.exclusions, recurrenceId.date])];
      continue;
    }
    const changed = baseFromRaw(raw, targetTimeZone);
    master.modifications.push({
      original_date: recurrenceId.date,
      ...(changed.date !== recurrenceId.date ? { date: changed.date } : {}),
      title: changed.title || master.title,
      location: changed.location,
      start_time: changed.start_time,
      end_time: changed.end_time,
      all_day: changed.all_day,
    });
  }
  const nameLine = unfold(content)
    .map(parseProperty)
    .find((p) => p?.name === "X-WR-CALNAME");
  return { name: nameLine ? unescapeText(nameLine.value) : null, events };
}

function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function foldLine(line: string): string {
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let current = "";
  for (const char of line) {
    if (encoder.encode(current + char).length > 74 && current) {
      chunks.push(current);
      current = char;
    } else current += char;
  }
  chunks.push(current);
  return chunks.join("\r\n ");
}

function recurrenceLine(recurrence: RecurrenceInput): string {
  return `RRULE:${formatRrule(recurrence as Recurrence)}`;
}

/**
 * O parâmetro TZID que acompanha DTSTART/DTEND/EXDATE/RECURRENCE-ID de um evento com horário.
 *
 * Sem ele, o valor é "hora flutuante" (RFC 5545 §3.3.5): cada cliente lê no fuso de quem abre, e
 * o compromisso muda de hora ao atravessar a fronteira. Era o que o eutimea exportava — o tipo
 * nem carregava o fuso, então todo evento saía flutuante.
 *
 * As QUATRO propriedades precisam do MESMO parâmetro. EXDATE e RECURRENCE-ID identificam uma
 * ocorrência por igualdade com o DTSTART expandido; se uma leva TZID e a outra não, o cliente não
 * casa as duas e a exclusão vira uma ocorrência fantasma que ninguém consegue apagar.
 */
function tzidParam(timeZone: string | null | undefined): string {
  return timeZone ? `;TZID=${timeZone}` : "";
}

function dateLines(
  event: Pick<IcsExportEvent, "date" | "start_time" | "end_time" | "all_day" | "time_zone">,
): string[] {
  if (event.all_day)
    return [
      `DTSTART;VALUE=DATE:${compactDate(event.date)}`,
      `DTEND;VALUE=DATE:${compactDate(addIsoDays(event.date, 1))}`,
    ];
  const tz = tzidParam(event.time_zone);
  const lines = [`DTSTART${tz}:${compactDateTime(event.date, event.start_time ?? "00:00")}`];
  // O DTEND cai no dia SEGUINTE quando o evento atravessa a meia-noite. Usar `event.date` fixo
  // aqui mandava um evento 21:00→06:00 terminando às 06:00 do MESMO dia, ou seja, quinze horas
  // antes de começar — o leitor do outro lado corrige na marra ou descarta.
  if (event.end_time) {
    lines.push(
      `DTEND${tz}:${compactDateTime(endDateOf(event.date, event.start_time, event.end_time), event.end_time)}`,
    );
  }
  return lines;
}

export function serializeIcs(
  events: IcsExportEvent[],
  calendarName: string,
  now = new Date(),
  options: { feed?: boolean } = {},
): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//eutimea//Agenda//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeText(calendarName)}`,
    // Link de assinatura (#75): o app do outro lado busca de novo a cada hora.
    ...(options.feed ? ["REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"] : []),
  ];

  // Todo TZID usado no arquivo EXIGE seu VTIMEZONE (RFC 5545 §3.2.19): não existe "referenciar
  // pelo nome IANA e deixar o cliente resolver". Emitir TZID pelado seria pior do que a hora
  // flutuante de antes — cliente estrito cai em UTC e a hora fica errada em SILÊNCIO. Os blocos
  // vêm antes dos VEVENT, que é onde todo leitor espera achá-los.
  const zones = [
    ...new Set(events.filter((event) => !event.all_day && event.time_zone).map((event) => event.time_zone!)),
  ].sort();
  if (zones.length) {
    const years = events
      .flatMap((event) => [event.date, event.recurrence?.until ?? ""])
      .map((date) => Number(date.slice(0, 4)))
      .filter((year) => Number.isInteger(year) && year > 1900);
    const fromYear = Math.min(now.getUTCFullYear(), ...years);
    // Margem à frente porque série sem `until` é expandida pelo cliente indefinidamente: sem
    // observância cobrindo o futuro, ele fica sem regra na próxima virada de horário de verão.
    const toYear = Math.max(now.getUTCFullYear(), ...years) + 5;
    for (const zone of zones) {
      const block = vtimezoneBlock(zone, fromYear, toYear);
      if (block) lines.push(...block);
    }
  }
  for (const event of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escapeText(event.uid)}`,
      `DTSTAMP:${stamp}`,
      `SUMMARY:${escapeText(event.title)}`,
      ...dateLines(event),
    );
    if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
    if (event.recurrence) lines.push(recurrenceLine(event.recurrence));
    if (event.exclusions?.length) {
      if (event.all_day) lines.push(`EXDATE;VALUE=DATE:${event.exclusions.map(compactDate).join(",")}`);
      else
        lines.push(
          `EXDATE${tzidParam(event.time_zone)}:${event.exclusions.map((date) => compactDateTime(date, event.start_time ?? "00:00")).join(",")}`,
        );
    }
    // VALARM por último dentro do VEVENT (ordem que os leitores esperam). DISPLAY em vez de
    // EMAIL: o e-mail é COISA NOSSA, feita pelo cron com o endereço da conta; anunciar ACTION
    // EMAIL exigiria ATTENDEE e faria o outro app tentar mandar e-mail no nosso lugar.
    if (event.remind_days != null) {
      lines.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        `TRIGGER:${triggerFromRemindDays(event.remind_days)}`,
        `DESCRIPTION:${escapeText(event.title)}`,
        "END:VALARM",
      );
    }
    lines.push("END:VEVENT");
    for (const modification of event.modifications ?? []) {
      const modificationLines = [
        "BEGIN:VEVENT",
        `UID:${escapeText(event.uid)}`,
        `DTSTAMP:${stamp}`,
        event.all_day
          ? `RECURRENCE-ID;VALUE=DATE:${compactDate(modification.original_date)}`
          : `RECURRENCE-ID${tzidParam(event.time_zone)}:${compactDateTime(modification.original_date, event.start_time ?? "00:00")}`,
        // a ocorrência modificada herda o fuso da SÉRIE: é a mesma hora de parede, num dia só
        `SUMMARY:${escapeText(modification.title)}`,
        ...dateLines({
          ...modification,
          date: modification.date ?? modification.original_date,
          time_zone: event.time_zone,
        }),
      ];
      if (modification.location) modificationLines.push(`LOCATION:${escapeText(modification.location)}`);
      modificationLines.push("END:VEVENT");
      lines.push(...modificationLines);
    }
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
