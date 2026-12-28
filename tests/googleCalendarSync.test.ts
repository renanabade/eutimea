import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness } from "./helpers/worker";
import { googleAuthorizationUrl, storeGoogleConnection } from "../worker/lib/googleCalendar";
import { __resetCryptoCachesForTests } from "../worker/lib/contentCrypto";
import type { Env } from "../worker/env";

afterEach(() => vi.unstubAllGlobals());

const TOKEN_KEK = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

describe("Google Calendar two-way sync", () => {
  // Without this path, a transient Google failure came out as 502 in the global automatic sync. Every screen open
  // fired the same attempt again and filled the console, although the already imported events remained intact in
  // eutimea.
  it("keeps local events available and delays new automatic attempts after an invalid patch", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Calendário local", { timeZone: "America/Sao_Paulo" });
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      const event = await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: sourceId,
        title: "Aula",
        date: "2026-08-31",
        start_time: "14:00",
        end_time: "15:00",
      });
      await storeGoogleConnection(
        { ...env, DB: h.db } as any,
        user.id,
        sourceId,
        "calendar@example.com",
        "refresh-token",
      );
      await h.db
        .prepare(
          `INSERT INTO google_calendar_event_links
           (user_id, source_id, agenda_event_id, google_event_id, google_etag, local_synced_at, google_updated_at)
         VALUES (?1, ?2, ?3, 'google-aula', 'etag', '2000-01-01 00:00:00', '2000-01-01T00:00:00Z')`,
        )
        .bind(user.id, sourceId, event.json.event.id)
        .run();
      let googleRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const method = init?.method ?? "GET";
          if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" });
          if (url.includes("/events?") && method === "GET") {
            googleRequests++;
            return Response.json({ items: [], nextSyncToken: "sync" });
          }
          if (url.endsWith("/events/google-aula") && method === "PATCH") {
            googleRequests++;
            return Response.json(
              { error: { errors: [{ reason: "invalid" }], message: "Invalid value" } },
              { status: 400 },
            );
          }
          throw new Error(`unexpected_google_request ${method} ${url}`);
        }),
      );

      const failed = await h.request(user.token, "POST", "/api/google-calendar/sync", { background: true });
      expect(failed.status).toBe(200);
      expect(failed.json).toMatchObject({ pulled: 0, pushed: 0, sync_failed: true });
      const status = await h.request(user.token, "GET", "/api/google-calendar/status");
      expect(status.json).toMatchObject({ error: "google_patch_400_invalid", has_cached_events: true });
      expect(
        (
          await h.db
            .prepare("SELECT id FROM agenda_events WHERE id = ?1 AND user_id = ?2")
            .bind(event.json.event.id, user.id)
            .first()
        )?.id,
      ).toBe(event.json.event.id);

      const deferred = await h.request(user.token, "POST", "/api/google-calendar/sync", { background: true });
      expect(deferred.status).toBe(200);
      expect(deferred.json).toMatchObject({ pulled: 0, pushed: 0, deferred: true });
      expect(googleRequests).toBe(2);
    } finally {
      await h.dispose();
    }
  });

  // Sync only touches /calendars/primary/events: calendar_id is born 'primary' in migration 0036 and nothing in the
  // code ever writes another value. So asking for `calendar.events` (which reaches EVERY visible calendar,
  // including those another person shared with whoever connected) is asking for more than is used. `.owned` covers
  // the whole use and is what the consent screen shows.
  it("asks only for the person's own calendar, not every one they can see", () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    } satisfies Partial<Env> as Env;

    const url = new URL(googleAuthorizationUrl(env, "oauth-state"));

    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/calendar.events.owned",
    ]);
  });

  // THE BUG THIS LOCKS DOWN (found on 2026-08-11): `agenda_events.updated_at` lives in two formats: the SQLite
  // DEFAULT writes "2026-08-11 22:47:24" (space, no time zone, but UTC) and the route's PATCH writes ISO with Z.
  // `Date.parse` reads the first as LOCAL time, so in a NEGATIVE time zone the database timestamp "happens" hours
  // later than it actually did. Result: an edit made shortly after the last sync looked OLDER than it and never
  // went up to Google, with no error or warning, the change just did not arrive. A test running in UTC sees none of
  // this, which is why this one forces the time zone in the comparison.
  it("a local edit goes up to Google even with both timestamp formats (negative time zone)", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Lia");
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      const local = await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: sourceId,
        title: "Do eutimea",
        date: "2026-08-12",
        start_time: "10:00",
        end_time: "11:00",
      });
      const localId = local.json.event.id as string;
      await storeGoogleConnection({ ...env, DB: h.db } as never, user.id, sourceId, "lia@example.com", "refresh-token");

      const patched: Array<Record<string, unknown>> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const method = init?.method ?? "GET";
          if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" });
          if (url.includes("/events?") && method === "GET") return Response.json({ items: [], nextSyncToken: "s" });
          if (url.endsWith("/events") && method === "POST") {
            return Response.json({ id: "g1", etag: "e1", updated: "2026-08-09T13:00:00.000Z" });
          }
          if (url.includes("/events/g1") && method === "PATCH") {
            patched.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return Response.json({ id: "g1", etag: "e2", updated: "2026-08-10T13:00:00.000Z" });
          }
          throw new Error(`unexpected_google_request ${method} ${url}`);
        }),
      );

      // 1st round: creates there and writes the link with local_synced_at = the database updated_at, which is born
      // in the format WITHOUT time zone ("2026-08-11 22:47:24"), the "treacherous" half of the comparison.
      const primeira = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(primeira.json.pushed).toBe(1);
      const link = await h.db
        .prepare("SELECT local_synced_at FROM google_calendar_event_links WHERE user_id = ?1")
        .bind(user.id)
        .first<{ local_synced_at: string }>();
      expect(link!.local_synced_at).not.toMatch(/[Zz]$/); // it really is the format without time zone

      // the person edits: the route writes ISO with Z, MINUTES later: newer, beyond any doubt.
      const carimboDoLink = link!.local_synced_at.replace(" ", "T");
      const depois = new Date(Date.parse(`${carimboDoLink}Z`) + 60_000).toISOString();
      await h.request(user.token, "PATCH", `/api/agenda/events/${localId}`, { title: "Editado no eutimea" });
      await h.db.prepare("UPDATE agenda_events SET updated_at = ?1 WHERE id = ?2").bind(depois, localId).run();

      const segunda = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(segunda.status).toBe(200);
      expect(segunda.json.pushed).toBe(1); // before: 0 in any negative time zone
      expect(patched[0]).toMatchObject({ summary: "Editado no eutimea" });
    } finally {
      await h.dispose();
    }
  });

  it("imports Google events, publishes local events and propagates a local deletion", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Lia");
      await h.db.prepare("UPDATE users SET time_zone = 'America/Sao_Paulo' WHERE id = ?1").bind(user.id).run();
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      const local = await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: sourceId,
        title: "Do eutimea",
        location: "Sala azul",
        date: "2026-08-12",
        start_time: "10:00",
        end_time: "11:00",
        time_zone: "Australia/Melbourne",
      });
      const localId = local.json.event.id as string;
      await storeGoogleConnection({ ...env, DB: h.db } as any, user.id, sourceId, "lia@example.com", "refresh-token");

      let syncRound = 1;
      const requests: Array<{ url: string; method: string }> = [];
      const postedBodies: Array<Record<string, unknown>> = [];
      const patchedBodies: Array<Record<string, unknown>> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const method = init?.method ?? "GET";
          requests.push({ url, method });
          if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" });
          if (url.includes("/events?") && method === "GET") {
            return Response.json(
              syncRound === 1
                ? {
                    items: [
                      {
                        id: "google-origin",
                        etag: "etag-origin",
                        status: "confirmed",
                        updated: "2026-08-09T12:00:00.000Z",
                        summary: "Do Google",
                        location: "Praça central",
                        start: { dateTime: "2026-08-13T13:00:00.000Z" },
                        end: { dateTime: "2026-08-13T14:00:00.000Z" },
                      },
                    ],
                    nextSyncToken: "sync-1",
                  }
                : { items: [], nextSyncToken: `sync-${syncRound}` },
            );
          }
          if (url.endsWith("/events") && method === "POST") {
            postedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return Response.json({ id: "google-from-local", etag: "etag-local", updated: "2026-08-09T13:00:00.000Z" });
          }
          if (url.includes("/events/google-from-local") && method === "PATCH") {
            patchedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return Response.json({ id: "google-from-local", etag: "etag-edited", updated: "2026-08-10T13:00:00.000Z" });
          }
          if (url.includes("/events/google-from-local") && method === "DELETE")
            return new Response(null, { status: 204 });
          throw new Error(`unexpected_google_request ${method} ${url}`);
        }),
      );

      const first = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(first.status).toBe(200);
      expect(first.json).toEqual({ pulled: 1, pushed: 1 });
      const titles = await h.db
        .prepare("SELECT title FROM agenda_events WHERE user_id = ?1 ORDER BY title")
        .bind(user.id)
        .all<{ title: string }>();
      expect(titles.results.map((row) => row.title)).toEqual(["Do Google", "Do eutimea"]);
      const remoteLocation = await h.db
        .prepare("SELECT location FROM agenda_events WHERE title = 'Do Google' AND user_id = ?1")
        .bind(user.id)
        .first<{ location: string | null }>();
      expect(remoteLocation?.location).toBe("Praça central");
      expect(postedBodies[0]?.location).toBe("Sala azul");
      expect((postedBodies[0]?.start as { timeZone?: string })?.timeZone).toBe("Australia/Melbourne");
      const remoteZone = await h.db
        .prepare("SELECT time_zone FROM agenda_events WHERE title = 'Do Google' AND user_id = ?1")
        .bind(user.id)
        .first<{ time_zone: string | null }>();
      expect(remoteZone?.time_zone).toBe("America/Sao_Paulo");

      const link = await h.db
        .prepare(
          "SELECT google_event_id, local_synced_at FROM google_calendar_event_links WHERE user_id = ?1 AND agenda_event_id = ?2",
        )
        .bind(user.id, localId)
        .first<{ google_event_id: string; local_synced_at: string }>();
      expect(link?.google_event_id).toBe("google-from-local");

      const edited = await h.request(user.token, "PATCH", `/api/agenda/events/${localId}`, {
        title: "Editado no eutimea",
      });
      expect(edited.status).toBe(200);
      // The timestamp comes from the link ITSELF, one minute ahead. Previously it was the literal
      // '2026-08-12T00:00:00.000Z': the clock reached the date and "newer than the sync" became "older", so the
      // test started failing on its own, without anyone touching the code. An absolute date in a test has an expiry
      // date.
      const sincronizadoEm = link!.local_synced_at.replace(" ", "T");
      const depoisDoSync = new Date(Date.parse(`${sincronizadoEm}Z`) + 60_000).toISOString();
      await h.db.prepare("UPDATE agenda_events SET updated_at = ?1 WHERE id = ?2").bind(depoisDoSync, localId).run();
      syncRound = 2;
      const updated = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(updated.status).toBe(200);
      expect(updated.json.pushed).toBe(1);
      // An event without OUR reminder does not tell Google's to shut up: `useDefault: true` lets the alarm the
      // person configured there apply. Imposing `overrides: []` would silence, in their account, notices they never
      // asked us to turn off.
      expect(patchedBodies[0]).toMatchObject({
        summary: "Editado no eutimea",
        reminders: { useDefault: true },
      });

      const removed = await h.request(user.token, "DELETE", `/api/agenda/events/${localId}`);
      expect(removed.status).toBe(200);
      syncRound = 3;
      const second = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(second.status).toBe(200);
      expect(second.json.pushed).toBe(1);
      expect(requests.some((request) => request.method === "DELETE" && request.url.includes("google-from-local"))).toBe(
        true,
      );
      const tombstone = await h.db
        .prepare(
          "SELECT COUNT(*) AS n FROM google_calendar_event_links WHERE user_id = ?1 AND google_event_id = 'google-from-local'",
        )
        .bind(user.id)
        .first<{ n: number }>();
      expect(tombstone?.n).toBe(0);
    } finally {
      await h.dispose();
    }
  });

  it("coalesces two simultaneous sync requests and publishes the local event once", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Nina");
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: sourceId,
        title: "Uma vez só",
        date: "2026-08-15",
        all_day: true,
      });
      await storeGoogleConnection({ ...env, DB: h.db } as any, user.id, sourceId, "nina@example.com", "refresh-token");

      let releaseList!: () => void;
      let enteredList!: () => void;
      const blocked = new Promise<void>((resolve) => {
        releaseList = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        enteredList = resolve;
      });
      let firstList = true;
      let creates = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const method = init?.method ?? "GET";
          if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" });
          if (url.includes("/events?") && method === "GET") {
            if (firstList) {
              firstList = false;
              enteredList();
              await blocked;
            }
            return Response.json({ items: [], nextSyncToken: "sync-coalesced" });
          }
          if (url.endsWith("/events") && method === "POST") {
            creates++;
            const body = JSON.parse(String(init?.body)) as { id: string };
            return Response.json({ id: body.id, etag: "etag-one", updated: "2026-08-09T13:00:00.000Z" });
          }
          throw new Error(`unexpected_google_request ${method} ${url}`);
        }),
      );

      const first = h.request(user.token, "POST", "/api/google-calendar/sync", {});
      await entered;
      const concurrent = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(concurrent.status).toBe(200);
      expect(concurrent.json.busy).toBe(true);
      releaseList();
      expect((await first).status).toBe(200);
      expect(creates).toBe(1);
      const state = await h.db
        .prepare(
          "SELECT sync_lock_token, sync_lock_until, last_synced_at FROM google_calendar_connections WHERE user_id = ?1",
        )
        .bind(user.id)
        .first<{ sync_lock_token: string | null; sync_lock_until: string | null; last_synced_at: string | null }>();
      expect(state?.sync_lock_token).toBeNull();
      expect(state?.sync_lock_until).toBeNull();
      expect(state?.last_synced_at).not.toBeNull();
    } finally {
      await h.dispose();
    }
  });

  it("reuses the deterministic Google id after a partial insert failure", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Ivo");
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      const local = await h.request(user.token, "POST", "/api/agenda/events", {
        source_id: sourceId,
        title: "Sem duplicar",
        date: "2026-08-16",
        all_day: true,
      });
      await storeGoogleConnection({ ...env, DB: h.db } as any, user.id, sourceId, "ivo@example.com", "refresh-token");

      const attemptedIds: string[] = [];
      let insertAttempt = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const method = init?.method ?? "GET";
          if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" });
          if (url.includes("/events?") && method === "GET")
            return Response.json({ items: [], nextSyncToken: "sync-idempotent" });
          if (url.endsWith("/events") && method === "POST") {
            insertAttempt++;
            const body = JSON.parse(String(init?.body)) as { id: string };
            attemptedIds.push(body.id);
            if (insertAttempt === 1) return Response.json({ error: { message: "lost response" } }, { status: 500 });
            return Response.json({ error: { message: "already exists" } }, { status: 409 });
          }
          if (method === "GET" && attemptedIds[0] && url.endsWith(`/events/${attemptedIds[0]}`)) {
            return Response.json({ id: attemptedIds[0], etag: "etag-existing", updated: "2026-08-09T13:00:00.000Z" });
          }
          throw new Error(`unexpected_google_request ${method} ${url}`);
        }),
      );

      expect((await h.request(user.token, "POST", "/api/google-calendar/sync", {})).status).toBe(502);
      expect((await h.request(user.token, "POST", "/api/google-calendar/sync", {})).status).toBe(200);
      expect(attemptedIds).toHaveLength(2);
      expect(new Set(attemptedIds).size).toBe(1);
      const link = await h.db
        .prepare("SELECT google_event_id FROM google_calendar_event_links WHERE user_id = ?1 AND agenda_event_id = ?2")
        .bind(user.id, local.json.event.id)
        .first<{ google_event_id: string }>();
      expect(link?.google_event_id).toBe(attemptedIds[0]);
    } finally {
      await h.dispose();
    }
  });

  it("asks for reconnection only when Google reports invalid_grant", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Bia");
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      await storeGoogleConnection({ ...env, DB: h.db } as any, user.id, sourceId, "bia@example.com", "refresh-token");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ error: "invalid_grant" }, { status: 400 })),
      );

      expect((await h.request(user.token, "POST", "/api/google-calendar/sync", {})).status).toBe(502);
      const status = await h.request(user.token, "GET", "/api/google-calendar/status");
      expect(status.json.needs_reconnect).toBe(true);
      expect(status.json.error).toBe("google_auth_invalid_grant");
    } finally {
      await h.dispose();
    }
  });

  it("keeps the connection active when Google reports a quota error", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Leo");
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      await storeGoogleConnection({ ...env, DB: h.db } as any, user.id, sourceId, "leo@example.com", "refresh-token");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" });
          return Response.json(
            {
              error: {
                errors: [{ reason: "rateLimitExceeded" }],
                message: "Quota exceeded",
              },
            },
            { status: 403 },
          );
        }),
      );

      expect((await h.request(user.token, "POST", "/api/google-calendar/sync", {})).status).toBe(502);
      const status = await h.request(user.token, "GET", "/api/google-calendar/status");
      expect(status.json.needs_reconnect).toBe(false);
      expect(status.json.error).toBe("google_list_403_rateLimitExceeded");
    } finally {
      await h.dispose();
    }
  });

  // Account without a saved time zone (legacy, or a sign-up that did not send one): before this the code fell back
  // to "UTC" and carried on. That wrote wrong recurrence into the PERSON'S calendar (the Google API expands the
  // series in the `timeZone` we send) and also persisted "UTC" in `agenda_events.time_zone`, which CONTRACTS §7
  // forbids reinterpreting later. Refusing is the answer: failing here is visible, writing wrong in a third-party
  // system is not.
  it("refuses to sync when the account has no time zone, instead of pretending it is UTC", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Sem fuso", { timeZone: null });
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      await storeGoogleConnection(
        { ...env, DB: h.db } as any,
        user.id,
        sourceId,
        "semfuso@example.com",
        "refresh-token",
      );
      const fetchSpy = vi.fn(async () => Response.json({ access_token: "access-token" }));
      vi.stubGlobal("fetch", fetchSpy);

      expect((await h.request(user.token, "POST", "/api/google-calendar/sync", {})).status).toBe(502);
      const status = await h.request(user.token, "GET", "/api/google-calendar/status");
      expect(status.json.error).toBe("google_time_zone_unknown");
      // not a case for reconnecting: the authorization is fine, the time zone is missing
      expect(status.json.needs_reconnect).toBe(false);
    } finally {
      await h.dispose();
    }
  });

  // The same goes for a CORRUPTED time zone: saved, but not an IANA name. Missing and invalid do not share a path
  // by accident: the second is damaged data and deserves the same brake.
  it("refuses to sync when the saved time zone is garbage", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Fuso torto", { timeZone: "Nao/Existe" });
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      await storeGoogleConnection({ ...env, DB: h.db } as any, user.id, sourceId, "torto@example.com", "refresh-token");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ access_token: "access-token" })),
      );

      expect((await h.request(user.token, "POST", "/api/google-calendar/sync", {})).status).toBe(502);
      const status = await h.request(user.token, "GET", "/api/google-calendar/status");
      expect(status.json.error).toBe("google_time_zone_unknown");
    } finally {
      await h.dispose();
    }
  });

  // SENTINEL (2026-08-26): a refusal from encryption is not a failure of the Google connection.
  //
  // The POST /sync catch only excepted `google_not_connected` and sent everything else to the 502
  // `google_sync_failed`. ContentCryptoUnavailableError is an Error with that message, so it fell there, and
  // app.onError, which exists to turn it into a 503 with a STABLE error and copy in the 6 languages ("nothing was
  // deleted, it is temporary"), never saw the error. The person was told to reconnect an account that is perfectly
  // connected.
  //
  // The case is set up on purpose with a valid source AND a valid time zone: they are the two guards that run
  // BEFORE getOrCreateDek (lib/googleCalendar.ts:419 and :431), and both also end in 502. Asserting only the status
  // would make the test pass by proving the neighbor, which is why the assertion is on the error CODE, and the
  // sibling test right above proves the time zone 502 still stands.
  it("KEK missing on sync: 503 encrypted_content_unavailable, not a connection 502", async () => {
    const KEK = randomBytes(32).toString("base64");
    const ADMIN_SECRET = `segredo-sync-${randomBytes(8).toString("hex")}`;
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
      CONTENT_KEK: KEK,
      CRYPTO_ADMIN_SECRET: ADMIN_SECRET,
    };
    const h = await makeHarness(env);
    try {
      const activate = await h.request(null, "POST", "/api/admin/crypto/activate", undefined, {
        "x-crypto-admin-secret": ADMIN_SECRET,
        "CF-Connecting-IP": "10.0.0.9",
      });
      expect(activate.status).toBe(200);

      const user = await h.createUser("Cifra sumida", { timeZone: "America/Sao_Paulo" });
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      // an encrypted event guarantees this account ALREADY has a DEK: that is what makes getOrCreateDek refuse when
      // the key disappears, instead of treating it as "account without encryption".
      expect(
        (
          await h.request(user.token, "POST", "/api/agenda/events", {
            source_id: sourceId,
            title: "Consulta",
            date: "2026-09-10",
            start_time: "09:00",
            end_time: "10:00",
          })
        ).status,
      ).toBe(201);
      await storeGoogleConnection(
        { ...env, DB: h.db } as any,
        user.id,
        sourceId,
        "sumida@example.com",
        "refresh-token",
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ access_token: "access-token" })),
      );

      // a new isolate would have no DEK cache; without this the already resolved key would mask the scenario
      __resetCryptoCachesForTests();

      const res = await h.requestWithEnv(
        { CONTENT_KEK: undefined },
        user.token,
        "POST",
        "/api/google-calendar/sync",
        {},
      );
      expect(res.status, "recusa da cifra não pode virar falha de conexão").toBe(503);
      expect(res.json.error).toBe("encrypted_content_unavailable");
    } finally {
      await h.dispose();
    }
  });

  it("does not import Google Calendar reminders as email remind_days", async () => {
    const env = {
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_SECRET: "google-secret-test",
      GOOGLE_TOKEN_KEK: TOKEN_KEK,
      APP_URL: "http://test",
    };
    const h = await makeHarness(env);
    try {
      const user = await h.createUser("Lia", { timeZone: "America/Sao_Paulo" });
      const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const sourceId = source.json.source.id as string;
      await storeGoogleConnection({ ...env, DB: h.db } as any, user.id, sourceId, "lia@example.com", "refresh-token");

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const method = init?.method ?? "GET";
          if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" });
          if (url.includes("/events?") && method === "GET") {
            return Response.json({
              items: [
                {
                  id: "google-with-reminder",
                  status: "confirmed",
                  summary: "Consulta com lembrete no Google",
                  start: { dateTime: "2026-08-20T14:00:00-03:00" },
                  end: { dateTime: "2026-08-20T15:00:00-03:00" },
                  reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 1440 }] },
                },
              ],
              nextSyncToken: "sync-no-email-remind",
            });
          }
          throw new Error(`unexpected_google_request ${method} ${url}`);
        }),
      );

      const res = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(res.status).toBe(200);
      expect(res.json.pulled).toBe(1);

      const saved = await h.db
        .prepare("SELECT remind_days FROM agenda_events WHERE user_id = ?1 AND source_id = ?2")
        .bind(user.id, sourceId)
        .first<{ remind_days: number | null }>();
      expect(saved?.remind_days).toBeNull();
    } finally {
      await h.dispose();
    }
  });
});
