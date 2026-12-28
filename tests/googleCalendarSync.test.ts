import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness } from "./helpers/worker";
import { googleAuthorizationUrl, storeGoogleConnection } from "../worker/lib/googleCalendar";
import { __resetCryptoCachesForTests } from "../worker/lib/contentCrypto";
import type { Env } from "../worker/env";

afterEach(() => vi.unstubAllGlobals());

const TOKEN_KEK = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

describe("Google Calendar two-way sync", () => {
  // Sem este caminho, uma falha transitória do Google saía como 502 no sync automático global.
  // Toda abertura de tela voltava a disparar a mesma tentativa e enchia o console, embora os
  // eventos já importados continuassem intactos no eutimea.
  it("mantém os eventos locais disponíveis e adia novas tentativas automáticas depois de um patch inválido", async () => {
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

  // O sync só encosta em /calendars/primary/events — o calendar_id nasce 'primary' na migration
  // 0036 e nada no código jamais escreve outro valor. Então pedir `calendar.events` (que alcança
  // TODO calendário visível, inclusive os que outra pessoa compartilhou com quem conectou) é pedir
  // mais do que se usa. `.owned` cobre o uso inteiro e é o que a tela de consentimento mostra.
  it("pede só o calendário da própria pessoa, não todos os que ela enxerga", () => {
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

  // O BUG QUE ISTO TRAVA (achado em 2026-08-11): `agenda_events.updated_at` convive em dois
  // formatos — o DEFAULT do SQLite grava "2026-08-11 22:47:24" (espaço, sem fuso, mas UTC) e o
  // PATCH da rota grava ISO com Z. `Date.parse` lê o primeiro como hora LOCAL, então em fuso
  // NEGATIVO o carimbo do banco "acontece" horas mais tarde do que de fato aconteceu. Resultado:
  // uma edição feita pouco depois do último sync parecia mais VELHA que ele e nunca subia pro
  // Google — sem erro, sem aviso, a alteração só não chegava. Um teste que rode em UTC não vê
  // nada disso, por isso este aqui força o fuso na comparação.
  it("edição local sobe pro Google mesmo com os dois formatos de carimbo (fuso negativo)", async () => {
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

      // 1ª rodada: cria lá e grava o link com local_synced_at = updated_at do banco, que nasce no
      // formato SEM fuso ("2026-08-11 22:47:24") — a metade "traiçoeira" da comparação.
      const primeira = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(primeira.json.pushed).toBe(1);
      const link = await h.db
        .prepare("SELECT local_synced_at FROM google_calendar_event_links WHERE user_id = ?1")
        .bind(user.id)
        .first<{ local_synced_at: string }>();
      expect(link!.local_synced_at).not.toMatch(/[Zz]$/); // é mesmo o formato sem fuso

      // a pessoa edita: a rota grava ISO com Z, MINUTOS depois — mais novo, sem sombra de dúvida.
      const carimboDoLink = link!.local_synced_at.replace(" ", "T");
      const depois = new Date(Date.parse(`${carimboDoLink}Z`) + 60_000).toISOString();
      await h.request(user.token, "PATCH", `/api/agenda/events/${localId}`, { title: "Editado no eutimea" });
      await h.db.prepare("UPDATE agenda_events SET updated_at = ?1 WHERE id = ?2").bind(depois, localId).run();

      const segunda = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(segunda.status).toBe(200);
      expect(segunda.json.pushed).toBe(1); // antes: 0 em qualquer fuso negativo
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
      // O carimbo sai do PRÓPRIO link, um minuto adiante. Antes era a literal
      // '2026-08-12T00:00:00.000Z': o relógio alcançou a data e o "mais novo que o sync" virou
      // "mais velho" — o teste passou a falhar sozinho, sem ninguém tocar no código. Data
      // absoluta em teste tem prazo de validade.
      const sincronizadoEm = link!.local_synced_at.replace(" ", "T");
      const depoisDoSync = new Date(Date.parse(`${sincronizadoEm}Z`) + 60_000).toISOString();
      await h.db.prepare("UPDATE agenda_events SET updated_at = ?1 WHERE id = ?2").bind(depoisDoSync, localId).run();
      syncRound = 2;
      const updated = await h.request(user.token, "POST", "/api/google-calendar/sync", {});
      expect(updated.status).toBe(200);
      expect(updated.json.pushed).toBe(1);
      // Evento sem lembrete NOSSO não manda o do Google calar a boca: `useDefault: true` deixa
      // valer o alarme que a pessoa configurou lá. Impor `overrides: []` silenciaria, na conta
      // dela, avisos que ela nunca nos pediu para desligar.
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

  // Conta sem fuso salvo (legado, ou cadastro que não mandou): antes daqui o código caía em "UTC"
  // e seguia em frente. Isso escrevia recorrência errada no calendário DA PESSOA — a API do Google
  // expande a série no `timeZone` que a gente manda — e ainda persistia "UTC" em
  // `agenda_events.time_zone`, que o CONTRACTS §7 proíbe reinterpretar depois. Recusar é a
  // resposta: falhar aqui é visível, escrever errado num sistema de terceiro não é.
  it("recusa sincronizar quando a conta não tem fuso — em vez de fingir que é UTC", async () => {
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
      // não é caso de reconectar: a autorização está boa, falta o fuso
      expect(status.json.needs_reconnect).toBe(false);
    } finally {
      await h.dispose();
    }
  });

  // O mesmo vale pro fuso CORROMPIDO: salvo, mas não é um nome IANA. Ausente e inválido não
  // compartilham caminho por acaso — o segundo é dado estragado e merece o mesmo freio.
  it("recusa sincronizar quando o fuso salvo é lixo", async () => {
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

  // SENTINELA (2026-08-26) — a recusa da cifra não é falha da conexão com o Google.
  //
  // O catch de POST /sync excetuava só `google_not_connected` e mandava todo o resto pro 502
  // `google_sync_failed`. ContentCryptoUnavailableError é um Error com essa mensagem, então caía
  // ali — e o app.onError, que existe pra virar 503 com erro ESTÁVEL e copy nos 6 idiomas ("nada
  // foi apagado, é temporário"), nunca via o erro. A pessoa era mandada reconectar uma conta que
  // está perfeitamente conectada.
  //
  // O caso é montado de propósito com fonte válida E fuso válido: são as duas guardas que rodam
  // ANTES do getOrCreateDek (lib/googleCalendar.ts:419 e :431), e as duas também terminam em 502.
  // Asserir só o status faria o teste passar provando o vizinho — é por isso que a asserção é
  // sobre o CÓDIGO do erro, e o teste irmão logo acima prova que o 502 do fuso continua de pé.
  it("KEK ausente no sync: 503 encrypted_content_unavailable, não 502 de conexão", async () => {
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
      // um evento cifrado garante que esta conta JÁ tem DEK — é o que faz getOrCreateDek recusar
      // quando a chave some, em vez de tratar como "conta sem cifra".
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

      // isolate novo não teria cache de DEK; sem isto a chave já resolvida mascararia o cenário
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

  it("não importa lembretes do Google Calendar como remind_days por e-mail", async () => {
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
