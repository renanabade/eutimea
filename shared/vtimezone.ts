// shared/vtimezone.ts: VTIMEZONE block (RFC 5545 §3.2.19) for ICS export.
//
// The RFC requires every TZID used in an event to come with a VTIMEZONE component describing that zone's rules:
// there is no "reference the IANA name and the client resolves it". Without the block, a strict client falls back
// to UTC and the event time is silently wrong.
//
// The Workers runtime (workerd) has `Intl` with full IANA data but does not expose the raw tzdata: transition rules
// cannot be read from a file. The technique here is the same as shared/zonedTime.ts (find a zone's offset at an
// instant by formatting that instant IN that zone via `Intl` and comparing with the corresponding UTC), only now
// sweeping a range of years to find the daylight saving transitions themselves. The offset function is duplicated
// here (not imported from zonedTime.ts) on purpose: that file may be edited in parallel, and a cross import would
// create coupling and collision risk needlessly.

import { isValidTimeZone } from "./region";

// Building an `Intl.DateTimeFormat` is MUCH more expensive than using it, and the daily sweep does thousands of
// offset reads per zone. Without this cache, an export of a few years spent hundreds of milliseconds just
// recreating formatters, so the formatter is per zone, not per call. The Map lives in the isolate and dies with it;
// the key is the IANA name, which arrives already validated.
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

/** Zone offset at that instant, in minutes (east positive). */
function offsetMinutesAt(epochMs: number, timeZone: string): number {
  const p = partsAt(epochMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - epochMs) / 60_000);
}

// Wall time in the format DTSTART/RDATE require inside VTIMEZONE: `YYYYMMDDTHHMMSS`, without `Z` and without
// `TZID`.
//
// The offset used is the DEPARTURE one (`TZOFFSETFROM`), not the arrival one. This is the subtle point of §3.6.5:
// the observance describes the transition as seen from BEFORE it. In New York the clock reads 2am (EST) and jumps
// to 3am (EDT): the standard, which Google and Apple emit, is `DTSTART:...T020000`. Formatting the transition
// instant in the zone itself would return 3am and shift the observance by one hour, getting wrong any event
// scheduled within that window.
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

// TZNAME is optional in the RFC: if the runtime cannot give a useful name for the instant, the line is simply
// omitted. `shortOffset` always exists for any valid zone (unlike `short`, which only has a named abbreviation
// where ICU carries one).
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

const STEP_MS = 24 * 60 * 60 * 1000; // daily sweep: no real zone changes offset twice in the same day
// SECOND precision, not minute: stopping at the minute, the bisection returns the upper bound of the window
// (something like 07:00:28) and DTSTART comes out with residual seconds, while every real transition falls on an
// exact minute. It is ~6 more iterations per transition, and there are only a handful of transitions per file.
const SECOND_MS = 1_000;

// Knowing that offset(lo) === fromOffset and offset(hi) !== fromOffset, finds by bisection the first instant at
// which the new offset applies.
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

// An observance (STANDARD or DAYLIGHT): DTSTART on the first occurrence, the rest in RDATE. We never infer an RRULE
// from the samples (RFC §3.6.5 accepts an observance described only by RDATE, and a recurrence rule guessed from
// observed dates is where this kind of code goes wrong most, e.g. in years of DST policy transition).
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

/** Lines of a VTIMEZONE component covering [fromYear, toYear]. `null` if the zone is invalid. */
export function vtimezoneBlock(timeZone: string, fromYear: number, toYear: number): string[] | null {
  if (!isValidTimeZone(timeZone)) return null;

  const rangeStart = Date.UTC(fromYear, 0, 1, 0, 0, 0);
  const rangeEnd = Date.UTC(toYear + 1, 0, 1, 0, 0, 0);
  const transitions = findTransitions(rangeStart, rangeEnd, timeZone);

  const lines = ["BEGIN:VTIMEZONE", `TZID:${timeZone}`, `X-LIC-LOCATION:${timeZone}`];

  if (!transitions.length) {
    // Zone with no transition in the requested range (e.g. America/Sao_Paulo, no daylight saving time since 2019):
    // a single STANDARD observance, TZOFFSETFROM equal to TZOFFSETTO.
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
    // Increasing offset = entering daylight saving time; decreasing = back to standard. Each direction becomes its
    // own observance.
    const daylight = transitions.filter((t) => t.toOffset > t.fromOffset);
    const standard = transitions.filter((t) => t.toOffset < t.fromOffset);
    if (daylight.length) lines.push(...observanceLines("DAYLIGHT", daylight[0]!, daylight.slice(1), timeZone));
    if (standard.length) lines.push(...observanceLines("STANDARD", standard[0]!, standard.slice(1), timeZone));
  }

  lines.push("END:VTIMEZONE");
  return lines;
}
