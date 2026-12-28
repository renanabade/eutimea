// shared/calendarLink.ts: the calendar link the person pastes, before it goes to the network.
//
// Used by the one-off import and the subscription (#75): Google (secret or public iCal address),
// published Outlook, public iCloud, holiday feeds and any ICS server.
//
// WHY IT IS STRICT: the user types the address, and our server is the one that fetches it. A free-form
// address would turn the Worker into a messenger into someone's internal network (SSRF). The filter here
// covers the TEXT: scheme, credentials, port, internal names and literal IP.
// The Worker completes it by resolving the name via DNS before the fetch (worker/lib/calendarFetch.ts),
// because a public name can point to a private address.

/**
 * Same cap as agendaIcsFetchSchema. It lives here so the filter can say "address too long"
 *  with the right name: passing it through would make zValidator reject with a code-less 422, and
 *  the client would translate a PERMANENT failure as "temporary problem, try again".
 */
export const CALENDAR_LINK_MAX_LENGTH = 2048;

export type CalendarLinkError = "empty" | "malformed" | "too_long" | "unsupported_scheme" | "unsupported_host";

export type CalendarLinkResult = { ok: true; url: string } | { ok: false; error: CalendarLinkError };

/**
 * Names that are never a public calendar server, or that would make the Worker fetch
 *  itself. The app host (APP_URL) is checked in the Worker, which knows the environment.
 */
const BLOCKED_SUFFIXES = ["localhost", "local", "internal", "lan", "home.arpa", "workers.dev", "eutimea.com"] as const;

/** Literal IP address (v4 already normalized by `URL`, including decimal and hex; v6 in brackets). */
export function isIpLiteral(hostname: string): boolean {
  return hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

export function hostBlocked(hostname: string): boolean {
  const host = hostname.replace(/\.$/, "").toLowerCase();
  if (!host.includes(".") || isIpLiteral(host)) return true;
  return BLOCKED_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function ipv4Blocked(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** Does an address returned by DNS fall in an internal, reserved or metadata range? */
export function addressBlocked(address: string): boolean {
  const ip = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ipv4Blocked(ip);
  if (!ip.includes(":")) return true;
  const mapped = /::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return ipv4Blocked(mapped[1]!);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(ip)) return true;
  return (
    ip === "::" ||
    ip === "::1" ||
    /^f[cd]/.test(ip) ||
    /^fe[89ab]/.test(ip) ||
    /^ff/.test(ip) ||
    ip.startsWith("64:ff9b:") ||
    ip.startsWith("100:") ||
    ip.startsWith("2001:db8:") ||
    ip.startsWith("2002:")
  );
}

/**
 * Normalizes the pasted text into a fetchable https URL, or says why it cannot.
 *
 * `webcal://` is the scheme Apple hands out on the share button: same address,
 * different name. Replacing it with `https://` is what every calendar reader does.
 */
export function normalizeCalendarLink(input: string): CalendarLinkResult {
  const raw = input.trim().replace(/^[<"']+|[>"']+$/g, "");
  if (!raw) return { ok: false, error: "empty" };
  if (raw.length > CALENDAR_LINK_MAX_LENGTH) return { ok: false, error: "too_long" };

  // The swap is done on the TEXT, before parsing: `webcal:` is a "non-special" scheme and the
  // `URL` standard forbids promoting it to `https:` via the setter; the assignment is silently ignored.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase();
  let asHttps: string;
  if (scheme) {
    if (!["webcal", "webcals", "http", "https"].includes(scheme)) {
      return { ok: false, error: "unsupported_scheme" };
    }
    asHttps = raw.replace(/^[a-z][a-z0-9+.-]*:/i, "https:");
  } else if (/^[^\s/]+\.[^\s/]+(\/|$)/.test(raw)) {
    // Pasted without the beginning ("p52-calendars.icloud.com/published/…"): still an address.
    asHttps = `https://${raw}`;
  } else {
    return { ok: false, error: "malformed" };
  }

  let url: URL;
  try {
    url = new URL(asHttps);
  } catch {
    return { ok: false, error: "malformed" };
  }

  // Embedded credentials would leak out in our name; a non-standard port becomes port scanning.
  if (url.username || url.password || (url.port && url.port !== "443" && url.port !== "80")) {
    return { ok: false, error: "unsupported_host" };
  }
  // Port 80 came from the original http; the request always goes out over https, on the default port.
  url.port = "";
  if (hostBlocked(url.hostname)) return { ok: false, error: "unsupported_host" };

  url.hash = "";
  return { ok: true, url: url.toString() };
}

/**
 * The same filter for a redirect's `Location`. Calendar servers send you from one host
 * to another, so following is normal; following BLINDLY is not: the redirect is
 * chosen by the other side and would reopen the door the filter just closed.
 */
export function normalizeCalendarRedirect(location: string, from: string): CalendarLinkResult {
  let absolute: string;
  try {
    absolute = new URL(location, from).toString();
  } catch {
    return { ok: false, error: "malformed" };
  }
  return normalizeCalendarLink(absolute);
}

/** A real ICS starts here. It serves as the BODY filter, which is what really matters. */
export function looksLikeIcs(body: string): boolean {
  return /BEGIN:VCALENDAR/i.test(body.slice(0, 4096));
}
