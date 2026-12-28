// worker/lib/calendarFeeds.ts: subscription link for eutimea calendars (#75).
//
// Another app (Google Calendar, Apple Calendar, Outlook) subscribes to the link and reads the events; nothing comes
// back. The token has 256 bits and only its hash is stored in the database: the full link appears once, when
// generated. "Generate new link" swaps the token immediately and the old one starts answering 404.
//
// Only calendars the account OWNS are included (its own, the Google one and link subscriptions); those shared by
// other people are left out, because the data belongs to their owner.

import type { Env } from "../env";
import type { IcsExportEvent } from "../../shared/ics";
import { serializeIcs } from "../../shared/ics";
import { loadExportItems } from "./calendarExport";
import { decryptTitle } from "./sourceCrypto";

export interface CalendarFeedRow {
  id: string;
  scope: "all" | "source";
  source_id: string | null;
  hide_details: number;
  created_at: string;
  last_accessed_on: string | null;
}

export interface CalendarFeedView {
  id: string;
  scope: "all" | "source";
  source_id: string | null;
  source_ids: string[];
  hide_details: boolean;
  created_at: string;
  last_accessed_on: string | null;
}

const BUSY: Record<string, string> = {
  pt: "Ocupado",
  en: "Busy",
  es: "Ocupado",
  de: "Beschäftigt",
  fr: "Occupé",
  it: "Occupato",
};

function base64Url(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function tokenHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newFeedToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function feedUrl(env: Env, token: string): string {
  return `${(env.APP_URL ?? "http://localhost:8787").replace(/\/$/, "")}/api/calendar-feed/${token}.ics`;
}

/** Calendars the account owns (without those shared by other people). */
export async function ownedCalendarIds(env: Env, userId: string): Promise<string[]> {
  const rows = await env.DB.prepare("SELECT id FROM sources WHERE user_id = ?1 AND type = 'calendar' ORDER BY position")
    .bind(userId)
    .all<{ id: string }>();
  return rows.results.map((row) => row.id);
}

export async function listFeeds(env: Env, userId: string): Promise<CalendarFeedView[]> {
  const [feeds, selections] = await env.DB.batch<CalendarFeedRow | { feed_id: string; source_id: string }>([
    env.DB.prepare(
      "SELECT id, scope, source_id, hide_details, created_at, last_accessed_on FROM calendar_feeds WHERE user_id = ?1 AND revoked_at IS NULL ORDER BY created_at",
    ).bind(userId),
    env.DB.prepare(
      "SELECT fs.feed_id, fs.source_id FROM calendar_feed_sources fs JOIN calendar_feeds f ON f.id = fs.feed_id WHERE f.user_id = ?1 AND f.revoked_at IS NULL",
    ).bind(userId),
  ]);
  const bySource = new Map<string, string[]>();
  for (const row of selections.results as { feed_id: string; source_id: string }[]) {
    bySource.set(row.feed_id, [...(bySource.get(row.feed_id) ?? []), row.source_id]);
  }
  return (feeds.results as CalendarFeedRow[]).map((row) => ({
    id: row.id,
    scope: row.scope,
    source_id: row.source_id,
    source_ids: bySource.get(row.id) ?? [],
    hide_details: row.hide_details === 1,
    created_at: row.created_at,
    last_accessed_on: row.last_accessed_on,
  }));
}

/** The feed content, or null when the token does not exist or has been revoked. */
export async function renderFeed(env: Env, token: string): Promise<{ body: string; etag: string } | null> {
  const feed = await env.DB.prepare(
    `SELECT f.id, f.user_id, f.scope, f.source_id, f.hide_details, f.last_accessed_on, u.locale
     FROM calendar_feeds f JOIN users u ON u.id = f.user_id
     WHERE f.token_hash = ?1 AND f.revoked_at IS NULL`,
  )
    .bind(await tokenHash(token))
    .first<CalendarFeedRow & { user_id: string; locale: string | null }>();
  if (!feed) return null;
  const owned = new Set(await ownedCalendarIds(env, feed.user_id));
  const chosen =
    feed.scope === "source"
      ? [feed.source_id ?? ""]
      : (
          await env.DB.prepare("SELECT source_id FROM calendar_feed_sources WHERE feed_id = ?1")
            .bind(feed.id)
            .all<{ source_id: string }>()
        ).results.map((row) => row.source_id);
  const sourceIds = chosen.filter((id) => owned.has(id));
  const single =
    feed.scope === "source" && sourceIds[0]
      ? await env.DB.prepare("SELECT id, user_id, title, title_enc, enc FROM sources WHERE id = ?1")
          .bind(sourceIds[0])
          .first<{ id: string; user_id: string; title: string; title_enc: string | null; enc: number }>()
      : null;
  const hide = feed.hide_details === 1;
  const busy = BUSY[(feed.locale ?? "en").slice(0, 2)] ?? BUSY.en!;
  const items = await loadExportItems(env, feed.user_id, sourceIds);
  const events: IcsExportEvent[] = items.map((item) => ({
    ...item.ics,
    // In the combined feed the same UID can come from two calendars (two subscriptions to the same origin): the
    // calendar id goes into the UID so each event stays unique.
    uid:
      feed.scope === "all" && !item.ics.uid.endsWith("@eutimea") ? `${item.source_id}.${item.ics.uid}` : item.ics.uid,
    // An outside app has no reason to fire reminders from here: only the person turns alerts on.
    remind_days: null,
    ...(hide
      ? {
          title: busy,
          location: null,
          modifications: (item.ics.modifications ?? []).map((modification) => ({
            ...modification,
            title: busy,
            location: null,
          })),
        }
      : {}),
  }));
  const name = (single ? await decryptTitle(env.DB, env, "sources", single) : "") || "eutimea";
  const body = serializeIcs(events, name, new Date(), { feed: true });
  const today = new Date().toISOString().slice(0, 10);
  if (feed.last_accessed_on !== today) {
    await env.DB.prepare("UPDATE calendar_feeds SET last_accessed_on = ?2 WHERE id = ?1").bind(feed.id, today).run();
  }
  const withoutStamp = body.replace(/^DTSTAMP:.*$/gm, "");
  return { body, etag: `"${(await tokenHash(withoutStamp)).slice(0, 32)}"` };
}
