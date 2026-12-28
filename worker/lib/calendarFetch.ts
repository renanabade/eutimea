// worker/lib/calendarFetch.ts: fetches a calendar by link, for the one-off import (POST /agenda/ics/fetch) and for
// subscriptions (#75).
//
// It is the only point in the product where the server fetches an address chosen from outside. The containment:
// text screening (shared/calendarLink.ts), the app's own host refused, the name resolved through DNS-over-HTTPS
// before the fetch and refused if it falls in an internal range, every redirect going through the same screening, a
// short timeout, a byte cap read in chunks and the body having to be a calendar. The link may be secret (Google's
// secret address gives access to the whole calendar): nothing here writes it to a log or error.

import type { Env } from "../env";
import {
  addressBlocked,
  looksLikeIcs,
  normalizeCalendarLink,
  normalizeCalendarRedirect,
  type CalendarLinkError,
} from "../../shared/calendarLink";

export const ICS_FETCH_TIMEOUT_MS = 10_000;
export const ICS_FETCH_MAX_BYTES = 2_000_000; // same cap as agendaIcsPreviewSchema
const ICS_FETCH_MAX_REDIRECTS = 3;
const DOH_URL = "https://cloudflare-dns.com/dns-query";

export type CalendarFetchError =
  | `link_${CalendarLinkError}`
  | "link_private"
  | "link_not_found"
  | "link_unreachable"
  | "link_too_large"
  | "link_not_calendar";

export type CalendarFetchResult =
  | { ok: true; content: string; etag: string | null; lastModified: string | null; refreshMinutes: number | null }
  | { ok: true; notModified: true }
  | { ok: false; error: CalendarFetchError; status: 400 | 502 };

// Reads in CHUNKS and gives up at the first byte above the cap. `content-length` is optional and declared by the
// other side: trusting it would bring the whole response into memory before comparing.
async function readCappedText(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > ICS_FETCH_MAX_BYTES) return null;
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > ICS_FETCH_MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const buffer = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(buffer);
}

/** The app itself (APP_URL) is never a target: fetching itself would open a loop. */
function ownHost(env: Env, hostname: string): boolean {
  try {
    return !!env.APP_URL && new URL(env.APP_URL).hostname === hostname;
  } catch {
    return false;
  }
}

/** Resolves A and AAAA through DNS-over-HTTPS; refuses if there is no address or if any is internal. */
async function hostResolvesPublic(hostname: string): Promise<boolean> {
  const answers: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const response = await fetch(`${DOH_URL}?name=${encodeURIComponent(hostname)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(ICS_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("dns_unavailable");
    const body = (await response.json()) as { Answer?: Array<{ type: number; data: string }> };
    for (const answer of body.Answer ?? []) if (answer.type === 1 || answer.type === 28) answers.push(answer.data);
  }
  return answers.length > 0 && !answers.some(addressBlocked);
}

/** Interval requested by the feed itself (REFRESH-INTERVAL / X-PUBLISHED-TTL), in minutes. */
export function feedRefreshMinutes(content: string): number | null {
  const match = /^(?:REFRESH-INTERVAL[^:]*|X-PUBLISHED-TTL):P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/im.exec(
    content.slice(0, 8192),
  );
  if (!match) return null;
  const [, w, d, h, m] = match.map((part) => Number(part ?? 0));
  const minutes = (w! * 7 + d!) * 1440 + h! * 60 + m!;
  return minutes > 0 ? minutes : null;
}

export async function fetchCalendarLink(
  env: Env,
  rawUrl: string,
  conditional: { etag?: string | null; lastModified?: string | null } = {},
): Promise<CalendarFetchResult> {
  const link = normalizeCalendarLink(rawUrl);
  if (!link.ok) return { ok: false, error: `link_${link.error}`, status: 400 };
  let target = link.url;
  for (let hop = 0; hop <= ICS_FETCH_MAX_REDIRECTS; hop++) {
    const hostname = new URL(target).hostname;
    if (ownHost(env, hostname)) return { ok: false, error: "link_unsupported_host", status: 400 };
    try {
      if (!(await hostResolvesPublic(hostname))) return { ok: false, error: "link_unsupported_host", status: 400 };
    } catch {
      return { ok: false, error: "link_unreachable", status: 502 };
    }
    let response: Response;
    try {
      response = await fetch(target, {
        redirect: "manual",
        signal: AbortSignal.timeout(ICS_FETCH_TIMEOUT_MS),
        headers: {
          accept: "text/calendar, text/plain;q=0.9, */*;q=0.1",
          ...(conditional.etag ? { "if-none-match": conditional.etag } : {}),
          ...(conditional.lastModified ? { "if-modified-since": conditional.lastModified } : {}),
        },
      });
    } catch {
      return { ok: false, error: "link_unreachable", status: 502 };
    }
    if (response.status === 304) return { ok: true, notModified: true };
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return { ok: false, error: "link_unreachable", status: 502 };
      const next = normalizeCalendarRedirect(location, target);
      if (!next.ok) return { ok: false, error: `link_${next.error}`, status: 400 };
      target = next.url;
      continue;
    }
    if (response.status === 401 || response.status === 403) return { ok: false, error: "link_private", status: 400 };
    // A broken, truncated or already disabled link is the most common failure, and it is permanent. iCloud returns
    // 400 for a published id that does not exist, so all three give the same message.
    if (response.status === 400 || response.status === 404 || response.status === 410) {
      return { ok: false, error: "link_not_found", status: 400 };
    }
    if (!response.ok) return { ok: false, error: "link_unreachable", status: 502 };
    const content = await readCappedText(response);
    if (content === null) return { ok: false, error: "link_too_large", status: 400 };
    if (!looksLikeIcs(content)) return { ok: false, error: "link_not_calendar", status: 400 };
    return {
      ok: true,
      content,
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
      refreshMinutes: feedRefreshMinutes(content),
    };
  }
  return { ok: false, error: "link_unreachable", status: 502 };
}
