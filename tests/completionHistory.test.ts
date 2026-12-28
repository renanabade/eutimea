// Histórico do concluído: sem Premium a janela é a dos últimos 7 dias no fuso da conta, por mais que
// o cliente peça; com Premium vai até 365. Os dias do cliente são os da conta, não os do aparelho.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { groupHistoryByDay, relativeHistoryDay } from "../src/features/history/historyDays";

describe("rota do histórico", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  /** Uma tarefa concluída `ago` dias atrás no calendário de São Paulo (UTC-3), ao meio-dia de lá. */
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

  it("conta grátis pedindo 365 dias recebe só os últimos 7 do fuso da conta", async () => {
    const user = await account(false);
    const res = await h.request(user.token, "GET", "/api/completion/history?days=365");
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ days: 7, limited: true });
    expect(titles(res.json)).toEqual(["Feito há 1", "Feito há 3", "Feito há 6"]);
  });

  it("premium recebe até 365 dias", async () => {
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

describe("dias do histórico", () => {
  it("agrupa pelo dia da conta e diz hoje e ontem por ele, não pelo aparelho", () => {
    // 01:30 UTC de 11/12 ainda é 10/12 em São Paulo; 23:00 UTC de 10/12 já é 11/12 em Tóquio.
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
