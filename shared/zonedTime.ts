// Explicit conversion between wall-clock time and instant. Only used when an event carries `time_zone`; a legacy
// event without a time zone stays floating (CONTRACTS §7).

function partsAt(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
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

function offsetAt(epochMs: number, timeZone: string): number {
  const p = partsAt(new Date(epochMs), timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - epochMs;
}

/** `YYYY-MM-DD` + `HH:MM` naquele fuso → instante. Duas passadas cobrem a troca de DST. */
export function zonedWallToInstant(date: string, time: string, timeZone: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let candidate = wallUtc - offsetAt(wallUtc, timeZone);
  candidate = wallUtc - offsetAt(candidate, timeZone);
  return new Date(candidate);
}

export function instantToZonedWall(instant: Date, timeZone: string): { date: string; time: string } {
  const p = partsAt(instant, timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}

export function convertWallTime(date: string, time: string, fromTimeZone: string, toTimeZone: string) {
  return instantToZonedWall(zonedWallToInstant(date, time, fromTimeZone), toTimeZone);
}
