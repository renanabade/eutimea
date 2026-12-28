// shared/ics.ts: reading and writing of the interoperable iCalendar subset used by the Calendar.
// The Calendar stores local wall-clock time (CONTRACTS §7). UTC/TZID instants from an external file
// are converted to the account's time zone; "floating" values keep the time written in the ICS.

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
  /** New day, when the occurrence was moved (DTSTART different from RECURRENCE-ID). */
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
  /** reminder read from VALARM, rounded to the nearest choice. null = the event had none. */
  remind_days: RemindDays | null;
  /** STATUS:CANCELLED on the master: the whole series was cancelled at the source. */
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
  /** reminder: lead time in days (VALARM/TRIGGER). Absent/null = event without reminder. */
  remind_days?: RemindDays | null;
  /**
   * IANA time zone the time was written in (`agenda_events.time_zone`). Absent/null = the event is
   * floating and goes out without TZID: the case of legacy events, which CONTRACTS §7 says not to
   * reinterpret. All-day never carries a time zone.
   */
  time_zone?: string | null;
}

// VALARM: the reminder in the format Google/Apple/Outlook speak to each other (RFC 5545).
//
// Storing the reminder as VALARM (and not in an X- extension of ours) is what makes it SURVIVE a
// change of app: export from here and the reminder arrives there; come back from there and it arrives here.
//
// What does NOT cross over: the firing time. eutimea sends the email in the morning in the account's time
// zone, while the standard TRIGGER is an offset from the event start. So what travels is the LEAD TIME IN
// DAYS, and someone else's "15 minutes before" alarm arrives here as "on the day", the closest choice that
// can be honored. Approximating and saying so is better than faking precision the product does not have.

const DURATION_RE = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;

/** Lead seconds of a TRIGGER. Negative = AFTER the start (does not become a reminder). */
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
  // "-P1D" = one day BEFORE (positive lead for us); "P1D" = after the start.
  return sign === "-" ? total : -total;
}

/** TRIGGER → the nearest choice the product offers (0/1/2 days), or null if none fits. */
export function remindDaysFromTrigger(value: string | null | undefined): RemindDays | null {
  if (!value) return null;
  const lead = triggerLeadSeconds(value);
  if (lead === null || lead < 0) return null; // alarm after the start: not a reminder here
  if (lead < 12 * 3_600) return 0; // up to 12 h before ≈ "on the day"
  if (lead < 36 * 3_600) return 1;
  return 2; // anything further goes into the largest we offer
}

/** The chosen lead time in TRIGGER format. "On the day" becomes the trigger at the start itself. */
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

/** Converts a civil time in `sourceZone` into an instant. The iteration covers offsets and daylight saving time. */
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
      /* Unknown TZID: preserves the wall time below. */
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
  // A DTEND on another date is not always a multi-day event. There are TWO legitimate cases:
  //   • all day, where the RFC DTEND is EXCLUSIVE (ends the next day by definition);
  //   • timed event crossing midnight, e.g. 23:00 → 00:30 the next day.
  // The rest stays out: without an end-date column, the product cannot represent more than ~24h.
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
    // The VEVENT reader does not open sub-blocks, so the VALARM lines arrive as props of the
    // event itself: the TRIGGER is found directly. Only the FIRST counts: the product has one
    // reminder per event, and an .ics with three alarms does not become three emails here.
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
 * The TZID parameter that accompanies DTSTART/DTEND/EXDATE/RECURRENCE-ID of a timed event.
 *
 * Without it, the value is "floating time" (RFC 5545 §3.3.5): each client reads it in the zone of whoever
 * opens it, and the appointment changes time when crossing a border. That is what eutimea exported: the type
 * did not even carry the zone, so every event went out floating.
 *
 * All FOUR properties need the SAME parameter. EXDATE and RECURRENCE-ID identify an
 * occurrence by equality with the expanded DTSTART; if one carries TZID and the other does not, the client
 * cannot match them and the exclusion becomes a ghost occurrence nobody can delete.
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
  // DTEND falls on the NEXT day when the event crosses midnight. Using a fixed `event.date`
  // here sent a 21:00→06:00 event ending at 06:00 of the SAME day, that is, fifteen hours
  // before starting: the reader on the other side fixes it by force or discards it.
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
    // Subscription link (#75): the app on the other side fetches it again every hour.
    ...(options.feed ? ["REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"] : []),
  ];

  // Every TZID used in the file REQUIRES its VTIMEZONE (RFC 5545 §3.2.19): there is no "reference
  // by IANA name and let the client resolve it". Emitting a bare TZID would be worse than the previous
  // floating time: a strict client falls back to UTC and the time is SILENTLY wrong. The blocks come
  // before the VEVENTs, which is where every reader expects them.
  const zones = [
    ...new Set(events.filter((event) => !event.all_day && event.time_zone).map((event) => event.time_zone!)),
  ].sort();
  if (zones.length) {
    const years = events
      .flatMap((event) => [event.date, event.recurrence?.until ?? ""])
      .map((date) => Number(date.slice(0, 4)))
      .filter((year) => Number.isInteger(year) && year > 1900);
    const fromYear = Math.min(now.getUTCFullYear(), ...years);
    // Margin ahead because a series without `until` is expanded by the client indefinitely: without
    // an observance covering the future, it has no rule at the next daylight saving transition.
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
    // VALARM last inside VEVENT (the order readers expect). DISPLAY instead of
    // EMAIL: the email is OURS, done by the cron with the account's address; announcing ACTION
    // EMAIL would require ATTENDEE and make the other app try to send email in our place.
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
        // the modified occurrence inherits the SERIES time zone: it is the same wall-clock time, on one day only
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
