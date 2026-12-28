// tests/calendarSubscriptions.test.ts: calendar subscribed by iCal link (#75): the SSRF filter, the feed mirror,
// truly read-only, the 3/20/2000 ceilings and the link as a secret.
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { DOH_PREFIX, dohResponse } from "./helpers/dns";
import { addressBlocked, normalizeCalendarLink } from "../shared/calendarLink";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await h?.dispose();
});

const SECRET_PATH = "/calendar/ical/pessoa%40example.com/private-0123456789abcdefSEGREDO/basic.ics";
const LINK = `webcal://calendar.example.com${SECRET_PATH}`;

const feed = (events: string[], name = "Faculdade") =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example//EN",
    `X-WR-CALNAME:${name}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT2H",
    ...events,
    "END:VCALENDAR",
  ].join("\r\n");
const vevent = (uid: string, lines: string[]) =>
  ["BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20261001T120000Z", ...lines, "END:VEVENT"].join("\r\n");

const BASE = feed([
  vevent("aula@example.com", [
    "SUMMARY:Aula de Cálculo",
    "LOCATION:Sala 3",
    "DTSTART;TZID=America/Sao_Paulo:20261102T190000",
    "DTEND;TZID=America/Sao_Paulo:20261102T210000",
    "RRULE:FREQ=WEEKLY;BYDAY=MO",
    "EXDATE;TZID=America/Sao_Paulo:20261109T190000",
  ]),
  vevent("aula@example.com", [
    "RECURRENCE-ID;TZID=America/Sao_Paulo:20261116T190000",
    "SUMMARY:Aula de Cálculo (sala nova)",
    "DTSTART;TZID=America/Sao_Paulo:20261116T200000",
    "DTEND;TZID=America/Sao_Paulo:20261116T220000",
  ]),
  vevent("feriado@example.com", [
    "SUMMARY:Proclamação da República",
    "DTSTART;VALUE=DATE:20261115",
    "DTEND;VALUE=DATE:20261116",
  ]),
  vevent("cancelado@example.com", [
    "SUMMARY:Palestra cancelada",
    "STATUS:CANCELLED",
    "DTSTART:20261120T150000Z",
    "DTEND:20261120T160000Z",
  ]),
  vevent("feriado@example.com", ["SUMMARY:Duplicado", "DTSTART;VALUE=DATE:20261116"]),
]);

type Served = { status?: number; body?: string; headers?: Record<string, string> };
/** The feed answers with whatever `serve` says now; DNS is always simulated. */
function stubFeed(serve: () => Served) {
  const calls: Array<{ url: string; headers: Headers }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(DOH_PREFIX)) return dohResponse(url);
      calls.push({ url, headers: new Headers(init?.headers) });
      const served = serve();
      return new Response(served.status === 304 ? null : (served.body ?? BASE), {
        status: served.status ?? 200,
        headers: served.headers,
      });
    }),
  );
  return calls;
}

let ip = 0;
const ownIp = () => ({ "CF-Connecting-IP": `198.51.100.${++ip % 250}` });
let kekValue = "";

async function setup() {
  kekValue = randomBytes(32).toString("base64");
  h = await makeHarness({ CALENDAR_LINK_KEK: kekValue });
  const user = await h.createUser();
  await h.db.prepare("UPDATE users SET time_zone='America/Sao_Paulo' WHERE id=?1").bind(user.id).run();
  return user;
}
const subscribe = (token: string, url = LINK) =>
  h.request(token, "POST", "/api/calendar-subscriptions", { url }, ownIp());
const eventsOf = (sourceId: string) =>
  h.db
    .prepare(
      "SELECT id, title, date, start_time, all_day, recurrence_json, remind_days, time_zone FROM agenda_events WHERE source_id=?1 ORDER BY date",
    )
    .bind(sourceId)
    .all<Record<string, unknown>>()
    .then((r) => r.results);
const due = (sourceId: string) =>
  h.db
    .prepare(
      "UPDATE calendar_subscriptions SET next_attempt_at='2000-01-01T00:00:00.000Z', last_fetched_at=NULL WHERE source_id=?1",
    )
    .bind(sourceId)
    .run();

describe("link filter (SSRF)", () => {
  it.each([
    "https://localhost/a.ics",
    "https://127.0.0.1/a.ics",
    "https://[::1]/a.ics",
    "https://10.1.2.3/a.ics",
    "https://192.168.0.10/a.ics",
    "http://169.254.169.254/latest/meta-data",
    "http://2130706433/a.ics",
    "http://0x7f000001/a.ics",
    "https://[::ffff:127.0.0.1]/a.ics",
    "https://cal.example.com:8080/a.ics",
    "https://user:pass@cal.example.com/a.ics",
    "https://eutimea.com/api/x.ics",
    "https://app.eutimea.com/x.ics",
    "https://x.workers.dev/a.ics",
    "https://intranet.internal/a.ics",
    "https://printer.local/a.ics",
  ])("rejects %s", (url) => {
    expect(normalizeCalendarLink(url)).toEqual({ ok: false, error: "unsupported_host" });
  });

  it.each(["file:///etc/passwd", "ftp://cal.example.com/a.ics", "javascript:alert(1)"])(
    "rejects the scheme of %s",
    (url) => {
      expect(normalizeCalendarLink(url)).toEqual({ ok: false, error: "unsupported_scheme" });
    },
  );

  it("accepts Google, Outlook and iCloud, always over https", () => {
    expect(normalizeCalendarLink("webcal://p52-caldav.icloud.com/published/2/X")).toEqual({
      ok: true,
      url: "https://p52-caldav.icloud.com/published/2/X",
    });
    expect(normalizeCalendarLink("http://outlook.office365.com:80/owa/calendar/a/b/calendar.ics")).toEqual({
      ok: true,
      url: "https://outlook.office365.com/owa/calendar/a/b/calendar.ics",
    });
    expect(normalizeCalendarLink("https://calendar.google.com/calendar/ical/x/public/basic.ics").ok).toBe(true);
  });

  it.each([
    ["10.0.0.1", true],
    ["172.20.1.1", true],
    ["100.64.0.1", true],
    ["169.254.169.254", true],
    ["::1", true],
    ["fd00::1", true],
    ["fe80::1", true],
    ["::ffff:192.168.1.1", true],
    ["0.0.0.0", true],
    ["8.8.8.8", false],
    ["2606:4700::1111", false],
  ])("resolved address %s blocked = %s", (address, blocked) => {
    expect(addressBlocked(address as string)).toBe(blocked);
  });

  it("a public host that resolves to an internal IP, or a redirect to one, does not become a fetch", async () => {
    const user = await setup();
    const calls = stubFeed(() => ({ status: 302, headers: { location: "https://cal.privado.example.com/x.ics" } }));
    expect((await subscribe(user.token, "https://cal.privado.example.com/a.ics")).json.error).toBe(
      "link_unsupported_host",
    );
    expect(calls).toHaveLength(0);
    const redirected = await subscribe(user.token);
    expect(redirected.json.error).toBe("link_unsupported_host");
    expect(calls).toHaveLength(1);
  });
});

describe("subscription by link", () => {
  it("creates a read-only calendar that mirrors the feed, without reminders", async () => {
    const user = await setup();
    stubFeed(() => ({ headers: { etag: '"v1"' } }));
    const created = await subscribe(user.token);
    expect(created.status).toBe(201);
    expect(created.json.title).toBe("Faculdade");
    const sourceId = created.json.source_id as string;

    const events = await eventsOf(sourceId);
    expect(events).toHaveLength(2); // weekly class + holiday; the cancelled and the repeated UID do not enter
    expect(events.find((e) => e.all_day === 1)).toMatchObject({ date: "2026-11-15", time_zone: null });
    expect(events.find((e) => e.recurrence_json)).toMatchObject({
      date: "2026-11-02",
      start_time: "19:00",
      time_zone: "America/Sao_Paulo",
    });
    expect(events.every((e) => e.remind_days === null)).toBe(true);
    const exceptions = await h.db
      .prepare("SELECT action, original_date FROM agenda_exceptions WHERE user_id=?1 ORDER BY original_date")
      .bind(user.id)
      .all();
    expect(exceptions.results).toEqual([
      { action: "cancel", original_date: "2026-11-09" },
      { action: "modify", original_date: "2026-11-16" },
    ]);

    const list = await h.request(user.token, "GET", "/api/calendar-subscriptions");
    expect(list.json).toMatchObject({
      limit: 3,
      premium: false,
      subscriptions: [{ source_id: sourceId, refresh_minutes: 120, last_error: null }],
    });
    expect(JSON.stringify(list.json)).not.toContain("SEGREDO");
    expect(list.json.subscriptions[0].url_label).toBe("calendar.example.com/….ics");
  });

  it("refuses to create, edit, delete and change occurrences of a subscribed event", async () => {
    const user = await setup();
    stubFeed(() => ({}));
    const sourceId = (await subscribe(user.token)).json.source_id as string;
    const [event] = await eventsOf(sourceId);
    expect(
      (
        await h.request(user.token, "POST", "/api/agenda/events", {
          source_id: sourceId,
          title: "Meu",
          date: "2026-11-03",
        })
      ).status,
    ).toBe(403);
    expect((await h.request(user.token, "PATCH", `/api/agenda/events/${event!.id}`, { title: "Outro" })).status).toBe(
      403,
    );
    expect((await h.request(user.token, "DELETE", `/api/agenda/events/${event!.id}`)).status).toBe(403);
    const series = (await eventsOf(sourceId)).find((e) => e.recurrence_json)!;
    expect(
      (
        await h.request(user.token, "POST", "/api/agenda/exceptions", {
          series_id: series.id,
          original_date: "2026-11-23",
          action: "cancel",
        })
      ).status,
    ).toBe(403);
    expect(
      (await h.request(user.token, "POST", "/api/agenda/ics/fetch", { source_id: sourceId, url: LINK }, ownIp()))
        .status,
    ).toBe(403);
    expect((await h.request(user.token, "POST", `/api/sources/${sourceId}/invite`)).status).toBe(422);
    expect(await eventsOf(sourceId)).toHaveLength(2);
  });

  it("a 2nd fetch without change does not rewrite; change and removal at the source show up; an error keeps the events", async () => {
    const user = await setup();
    let served: Served = { headers: { etag: '"v1"' } };
    const calls = stubFeed(() => served);
    const sourceId = (await subscribe(user.token)).json.source_id as string;
    const clock = () =>
      h.db
        .prepare("SELECT version FROM agenda_sync_clock")
        .first<{ version: number }>()
        .then((r) => r!.version);

    const before = await clock();
    served = { status: 304 };
    await due(sourceId);
    expect((await h.request(user.token, "POST", `/api/calendar-subscriptions/${sourceId}/refresh`)).json).toMatchObject(
      { ok: true, changed: false },
    );
    served = { body: BASE };
    await due(sourceId);
    await h.request(user.token, "POST", `/api/calendar-subscriptions/${sourceId}/refresh`);
    expect(await clock()).toBe(before);

    served = {
      body: feed([vevent("feriado@example.com", ["SUMMARY:Feriado nacional", "DTSTART;VALUE=DATE:20261115"])]),
    };
    await due(sourceId);
    expect((await h.request(user.token, "POST", `/api/calendar-subscriptions/${sourceId}/refresh`)).json).toMatchObject(
      { ok: true, changed: true },
    );
    expect(await eventsOf(sourceId)).toEqual([
      expect.objectContaining({ title: "Feriado nacional", date: "2026-11-15" }),
    ]);
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) n FROM agenda_exceptions WHERE user_id=?1")
        .bind(user.id)
        .first<{ n: number }>())!.n,
    ).toBe(0);

    served = { status: 404, body: "gone" };
    await due(sourceId);
    const failed = await h.request(user.token, "POST", `/api/calendar-subscriptions/${sourceId}/refresh`);
    expect(failed.json).toMatchObject({
      ok: false,
      error: "link_not_found",
      subscriptions: [{ last_error: "link_not_found" }],
    });
    expect(await eventsOf(sourceId)).toHaveLength(1);
    expect(calls.at(-1)!.url).toBe(`https://calendar.example.com${SECRET_PATH}`);
  });

  it("the cron fetch sends a conditional request", async () => {
    const user = await setup();
    const calls = stubFeed(() => ({ headers: { etag: '"v7"', "last-modified": "Sat, 31 Oct 2026 10:00:00 GMT" } }));
    const sourceId = (await subscribe(user.token)).json.source_id as string;
    await due(sourceId);
    const { runDueSubscriptions } = await import("../worker/lib/calendarSubscriptions");
    await runDueSubscriptions({ DB: h.db, CALENDAR_LINK_KEK: kekValue } as never);
    expect(calls.at(-1)!.headers.get("if-none-match")).toBe('"v7"');
  });

  it("removing the subscription deletes the calendar, events and the encrypted link", async () => {
    const user = await setup();
    stubFeed(() => ({}));
    const sourceId = (await subscribe(user.token)).json.source_id as string;
    expect((await h.request(user.token, "DELETE", `/api/sources/${sourceId}`)).status).toBe(200);
    expect(await eventsOf(sourceId)).toHaveLength(0);
    expect(
      await h.db.prepare("SELECT 1 FROM calendar_subscriptions WHERE source_id=?1").bind(sourceId).first(),
    ).toBeNull();
  });

  it("the link never appears in logs, not even when the fetch fails", async () => {
    const user = await setup();
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    let fail = false;
    stubFeed(() => (fail ? { status: 500 } : {}));
    const sourceId = (await subscribe(user.token)).json.source_id as string;
    fail = true;
    await due(sourceId);
    await h.request(user.token, "POST", `/api/calendar-subscriptions/${sourceId}/refresh`);
    expect(logged.join("\n")).not.toContain("SEGREDO");
    const stored = await h.db
      .prepare("SELECT url_enc FROM calendar_subscriptions WHERE source_id=?1")
      .bind(sourceId)
      .first<{ url_enc: string }>();
    expect(stored!.url_enc).not.toContain("SEGREDO");
  });
});

describe("limites", () => {
  it("Free subscribes to 3 without notice and the 4th gets 402; premium goes to 20 and the 21st is refused", async () => {
    const user = await setup();
    stubFeed(() => ({}));
    for (let i = 0; i < 3; i++) expect((await subscribe(user.token)).status).toBe(201);
    expect((await subscribe(user.token)).json).toEqual({ error: "subscription_limit", limit: 3 });
    expect((await subscribe(user.token)).status).toBe(402);

    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), user.id)
      .run();
    for (let i = 3; i < 20; i++) expect((await subscribe(user.token)).status).toBe(201);
    const over = await subscribe(user.token);
    expect(over.status).toBe(422);
    expect(over.json).toEqual({ error: "limit_reached", limit: 20 });
  });

  it("a subscription stores up to 2000 events, marks the cut and does not take up the person's own events", async () => {
    const user = await setup();
    const many = feed(
      Array.from({ length: 2001 }, (_, i) =>
        vevent(`e${i}@example.com`, [
          `SUMMARY:Evento ${i}`,
          `DTSTART;VALUE=DATE:${new Date(Date.UTC(2026, 10, 1) + (i % 600) * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "")}`,
        ]),
      ),
    );
    stubFeed(() => ({ body: many }));
    const sourceId = (await subscribe(user.token)).json.source_id as string;
    expect(await eventsOf(sourceId)).toHaveLength(2000);
    expect((await h.request(user.token, "GET", "/api/calendar-subscriptions")).json.subscriptions[0].truncated).toBe(
      true,
    );

    const own = (await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Meu" })).json.source
      .id;
    expect(
      (
        await h.request(user.token, "POST", "/api/agenda/events", {
          source_id: own,
          title: "Dentista",
          date: "2026-11-03",
        })
      ).status,
    ).toBe(201);
  }, 120_000); // 2000 rows: on real D1 the write exceeds the default 20 s
});
