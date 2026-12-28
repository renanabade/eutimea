// tests/calendarFeeds.test.ts: subscription link of eutimea calendars (#75): the public token feed, the selection
// for the combined feed, "Hide details", generating a new link and turning it off.
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { parseIcs } from "../shared/ics";

let h: Harness;
afterEach(async () => {
  await h?.dispose();
});

async function setup() {
  h = await makeHarness({ APP_URL: "https://eutimea.test" });
  const user = await h.createUser();
  await h.db.prepare("UPDATE users SET time_zone='America/Sao_Paulo', locale='pt' WHERE id=?1").bind(user.id).run();
  const calendar = async (title: string) =>
    (await h.request(user.token, "POST", "/api/sources", { type: "calendar", title })).json.source.id as string;
  const work = await calendar("Trabalho");
  const home = await calendar("Casa");
  const series = (
    await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: work,
      title: "Reunião de equipe",
      location: "Sala 2",
      date: "2026-11-02",
      start_time: "10:00",
      end_time: "11:00",
      time_zone: "America/Sao_Paulo",
      recurrence: { freq: "weekly", byDays: [1] },
    })
  ).json.event.id as string;
  await h.request(user.token, "POST", "/api/agenda/exceptions", {
    series_id: series,
    original_date: "2026-11-09",
    action: "cancel",
  });
  await h.request(user.token, "POST", "/api/agenda/exceptions", {
    series_id: series,
    original_date: "2026-11-16",
    action: "modify",
    payload: { title: "Reunião remarcada", start_time: "14:00", end_time: "15:00" },
  });
  await h.request(user.token, "POST", "/api/agenda/events", {
    source_id: home,
    title: "Dentista",
    date: "2026-11-05",
    all_day: true,
  });
  return { user, work, home };
}

const tokenOf = (url: string) => new URL(url).pathname.replace("/api/calendar-feed/", "");
const read = (url: string, headers?: Record<string, string>) =>
  h.request(null, "GET", `/api/calendar-feed/${tokenOf(url)}`, undefined, headers);
const rawFeed = (url: string) => read(url);

describe("calendar subscription link", () => {
  it("the combined feed carries only checked calendars, with time zone, exceptions and update time", async () => {
    const { user, work } = await setup();
    const created = await h.request(user.token, "POST", "/api/calendar-feeds", { scope: "all", source_ids: [work] });
    expect(created.status).toBe(201);
    expect(created.json.url).toMatch(/^https:\/\/eutimea\.test\/api\/calendar-feed\/[A-Za-z0-9_-]{43}\.ics$/);

    const res = await rawFeed(created.json.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe("private, max-age=300");
    const body = String(res.json ?? "");
    expect(body).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H");
    expect(body).toContain("BEGIN:VTIMEZONE");
    expect(body).not.toContain("Dentista");
    expect(body).not.toContain("VALARM");

    // Round trip: the same event, the same exception and the same time zone.
    const parsed = parseIcs(body, "America/Sao_Paulo").events;
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      title: "Reunião de equipe",
      location: "Sala 2",
      date: "2026-11-02",
      start_time: "10:00",
      exclusions: ["2026-11-09"],
    });
    expect(parsed[0]!.modifications).toEqual([
      expect.objectContaining({ original_date: "2026-11-16", title: "Reunião remarcada", start_time: "14:00" }),
    ]);

    const etag = res.headers.get("etag")!;
    expect((await read(created.json.url, { "if-none-match": etag })).status).toBe(304);
    const list = await h.request(user.token, "GET", "/api/calendar-feeds");
    expect(list.json.feeds).toEqual([
      expect.objectContaining({
        scope: "all",
        source_ids: [work],
        hide_details: false,
        last_accessed_on: new Date().toISOString().slice(0, 10),
      }),
    ]);
    expect(JSON.stringify(list.json)).not.toContain(tokenOf(created.json.url));
  });

  it("Hide details lets neither title nor location out", async () => {
    const { user, work } = await setup();
    const created = await h.request(user.token, "POST", "/api/calendar-feeds", {
      scope: "source",
      source_id: work,
      hide_details: true,
    });
    const body = String((await rawFeed(created.json.url)).json);
    expect(body).toContain("SUMMARY:Ocupado");
    expect(body).not.toMatch(/Reunião|Sala 2|^LOCATION:/m);
  });

  it("generating a new link kills the old one at once, and turning it off answers 404 without detail", async () => {
    const { user, home } = await setup();
    const created = await h.request(user.token, "POST", "/api/calendar-feeds", { scope: "source", source_id: home });
    const rotated = await h.request(user.token, "POST", `/api/calendar-feeds/${created.json.id}/rotate`);
    expect((await read(created.json.url)).status).toBe(404);
    expect((await rawFeed(rotated.json.url)).status).toBe(200);
    expect((await h.request(null, "HEAD", `/api/calendar-feed/${tokenOf(rotated.json.url)}`)).status).toBe(200);
    expect((await h.request(user.token, "DELETE", `/api/calendar-feeds/${created.json.id}`)).status).toBe(204);
    const gone = await rawFeed(rotated.json.url);
    expect(gone.status).toBe(404);
    expect(String(gone.json)).toBe("Not found");
    expect((await h.request(null, "GET", "/api/calendar-feed/nao-e-um-token.ics")).status).toBe(404);
  });

  it("another person's calendar does not enter, not even shared; another account does not touch the link", async () => {
    const { user, work } = await setup();
    const other = await h.createUser();
    const theirs = (await h.request(other.token, "POST", "/api/sources", { type: "calendar", title: "Dela" })).json
      .source.id as string;
    const invite = (await h.request(other.token, "POST", `/api/sources/${theirs}/invite`)).json.token as string;
    await h.request(user.token, "POST", `/api/invites/${invite}/accept`);
    expect(
      (await h.request(user.token, "POST", "/api/calendar-feeds", { scope: "all", source_ids: [work, theirs] })).status,
    ).toBe(400);
    expect(
      (await h.request(user.token, "POST", "/api/calendar-feeds", { scope: "source", source_id: theirs })).status,
    ).toBe(404);
    const mine = await h.request(user.token, "POST", "/api/calendar-feeds", { scope: "all", source_ids: [work] });
    expect((await h.request(other.token, "POST", `/api/calendar-feeds/${mine.json.id}/rotate`)).status).toBe(404);
    expect((await h.request(other.token, "DELETE", `/api/calendar-feeds/${mine.json.id}`)).status).toBe(404);
    expect(
      (await h.request(other.token, "PATCH", `/api/calendar-feeds/${mine.json.id}`, { hide_details: true })).status,
    ).toBe(404);
  });
});
