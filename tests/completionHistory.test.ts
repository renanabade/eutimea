// Completed history: without Premium the window is the last 7 days in the account's time zone, however much the
// client asks; with Premium it goes up to 365. The client's days are the account's, not the device's.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { groupHistoryByDay, relativeHistoryDay } from "../src/features/history/historyDays";

describe("history route", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  /** A task completed `ago` days back on the São Paulo calendar (UTC-3), at noon there. */
  async function doneDaysAgo(userId: string, sourceId: string, ago: number) {
    const itemId = randomUUID();
    const at = new Date(Date.now() - 3 * 3_600_000 - ago * 86_400_000);
    at.setUTCHours(15, 0, 0, 0);
    await h.db
      .prepare(
        "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position) VALUES (?1, ?2, ?3, ?4, '{}', 0)",
      )
      .bind(itemId, sourceId, userId, `Feito há ${ago}`)
      .run();
    await h.db
      .prepare(
        `INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at, updated_at) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)`,
      )
      .bind(`${sourceId}|${itemId}|${itemId}`, userId, sourceId, itemId, at.toISOString())
      .run();
  }
  async function account(premium: boolean) {
    const user = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
    const sourceId = randomUUID();
    await h.db
      .prepare(
        "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1, ?2, 'tasks', 'Tarefas', '{}', 0)",
      )
      .bind(sourceId, user.id)
      .run();
    for (const ago of [1, 3, 6, 10, 20, 30, 200]) await doneDaysAgo(user.id, sourceId, ago);
    if (premium)
      await h.db
        .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, 'ai:assistant', 'billing')")
        .bind(randomUUID(), user.id)
        .run();
    return user;
  }
  const titles = (json: { entries: { title: string }[] }) => json.entries.map((entry) => entry.title);

  it("a free account asking for 365 days gets only the last 7 of the account's time zone", async () => {
    const user = await account(false);
    const res = await h.request(user.token, "GET", "/api/completion/history?days=365");
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ days: 7, limited: true });
    expect(titles(res.json)).toEqual(["Feito há 1", "Feito há 3", "Feito há 6"]);
  });

  it("premium gets up to 365 days", async () => {
    const user = await account(true);
    const year = await h.request(user.token, "GET", "/api/completion/history?days=365");
    expect(year.json).toMatchObject({ days: 365, limited: false });
    expect(titles(year.json)).toEqual([
      "Feito há 1",
      "Feito há 3",
      "Feito há 6",
      "Feito há 10",
      "Feito há 20",
      "Feito há 30",
      "Feito há 200",
    ]);
    const month = await h.request(user.token, "GET", "/api/completion/history?days=30");
    expect(titles(month.json)).toEqual(["Feito há 1", "Feito há 3", "Feito há 6", "Feito há 10", "Feito há 20"]);
  });
});

describe("history days", () => {
  it("groups by the account's day and says today and yesterday by it, not by the device", () => {
    // 01:30 UTC on 12/11 is still 12/10 in São Paulo; 23:00 UTC on 12/10 is already 12/11 in Tokyo.
    const entries = [
      { completed_at: "2026-12-11T01:30:00Z", title: "noite" },
      { completed_at: "2026-12-10 23:00:00", title: "SQLite em UTC" },
      { completed_at: "2026-12-09T15:00:00Z", title: "anteontem" },
    ];
    expect(
      groupHistoryByDay(entries, "America/Sao_Paulo").map(([day, list]) => [day, list.map((e) => e.title)]),
    ).toEqual([
      ["2026-12-10", ["noite", "SQLite em UTC"]],
      ["2026-12-09", ["anteontem"]],
    ]);
    expect(groupHistoryByDay(entries, "Asia/Tokyo").map(([day]) => day)).toEqual(["2026-12-11", "2026-12-10"]);
    expect(relativeHistoryDay("2026-12-10", "2026-12-10")).toBe("today");
    expect(relativeHistoryDay("2026-12-09", "2026-12-10")).toBe("yesterday");
    expect(relativeHistoryDay("2026-02-28", "2026-03-01")).toBe("yesterday");
    expect(relativeHistoryDay("2026-12-08", "2026-12-10")).toBeNull();
  });
});
