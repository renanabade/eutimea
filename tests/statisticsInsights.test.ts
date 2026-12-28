// GET /api/statistics/insights: sem Premium, só o melhor período (7 dias) sai com valor; os outros
// padrões vão como metadados, sem número nem rótulo real no JSON. Com Premium, tudo em 30 dias.
// E a pausa herdada de quem era Premium continua podendo ser encerrada (R2-34).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { featureKey } from "../worker/lib/entitlements";
import { addDays, localDay } from "../shared/statistics";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h?.dispose();
});

const today = () => localDay(new Date().toISOString(), "UTC");
const monday = (date: string) => addDays(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));
const weekKey = (sourceId: string, itemId: string, date: string) =>
  `${sourceId}|week-${monday(date)}-dow-${new Date(`${date}T12:00:00Z`).getUTCDay()}|${itemId}`;

/** Conta com duas práticas diárias (manhã e noite) e 20 dias de marcas, alternando o horário. */
async function seeded(): Promise<TestUser> {
  const user = await h.createUser("Insights sintético", { timeZone: "UTC" });
  await h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(user.id).run();
  const source = await h.request(user.token, "POST", "/api/sources", { type: "rhythm", title: "Ritmo sintético" });
  const sourceId = source.json.source.id as string;
  const every = [0, 1, 2, 3, 4, 5, 6];
  const morning = (
    await h.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Prática A",
      payload: { dow: every, moment: "manha" },
    })
  ).json.item.id as string;
  const evening = (
    await h.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Prática B",
      payload: { dow: every, moment: "noite" },
    })
  ).json.item.id as string;
  const since = `${addDays(today(), -40)}T00:00:00.000Z`;
  await h.db
    .prepare("UPDATE statistics_rhythm_item_events SET recorded_at = ?2 WHERE user_id = ?1")
    .bind(user.id, since)
    .run();
  await h.db
    .prepare("UPDATE statistics_rhythm_source_events SET recorded_at = ?2 WHERE user_id = ?1")
    .bind(user.id, since)
    .run();
  await h.db.prepare("UPDATE statistics_coverage SET started_at = ?2 WHERE user_id = ?1").bind(user.id, since).run();
  const insert = h.db.prepare(
    "INSERT INTO statistics_completion_state(source_key,user_id,source_id,source_type,scope_key,completed_at,active) VALUES(?1,?2,?3,'rhythm',NULL,?4,1)",
  );
  const rows = [];
  for (let offset = -20; offset <= -1; offset++) {
    const date = addDays(today(), offset);
    const early = offset % 2 === 0;
    // Dias "cedo": as duas práticas (Dia Perfeito), a primeira às 08h. Dias "tarde": só a da noite, às 20h.
    if (early) rows.push(insert.bind(weekKey(sourceId, morning, date), user.id, sourceId, `${date}T08:00:00.000Z`));
    rows.push(
      insert.bind(weekKey(sourceId, evening, date), user.id, sourceId, `${date}T${early ? "09" : "20"}:00:00.000Z`),
    );
  }
  await h.db.batch(rows);
  return user;
}

describe("padrões da rotina no servidor", () => {
  it("conta grátis recebe só o melhor período em 7 dias e nenhum valor dos padrões bloqueados", async () => {
    const user = await seeded();
    const response = await h.request(user.token, "GET", "/api/statistics/insights");
    expect(response.status).toBe(200);
    const body = response.json as {
      premium: boolean;
      window: number;
      observedDays: number;
      insights: Array<Record<string, unknown>>;
    };
    expect(body).toMatchObject({ premium: false, window: 7, observedDays: 20 });
    expect(body.insights[0]).toMatchObject({
      id: "best_period",
      locked: false,
      ready: true,
      window: 7,
      value: { kind: "compare" },
    });
    const locked = body.insights.slice(1);
    expect(locked.map((insight) => insight.id)).toEqual(["hardest_weekday", "early_start_impact", "month_delta"]);
    for (const insight of locked)
      expect(Object.keys(insight).sort()).toEqual(["id", "locked", "minDays", "observedDays", "ready"]);
    expect(locked[0]).toEqual({ id: "hardest_weekday", locked: true, ready: true, minDays: 14, observedDays: 20 });
    const raw = JSON.stringify(body);
    expect(raw).not.toMatch(
      /"weekday"|early_pct|late_pct|"mult"|curr_pct|delta_pp|"steady"|"hardest"|"value":\{"kind":"(?!compare|single|habit)/,
    );
  });

  it("conta Premium recebe os três padrões calculados em 30 dias", async () => {
    const user = await seeded();
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,?3,'test')")
      .bind(randomUUID(), user.id, featureKey("statistics"))
      .run();
    const body = (await h.request(user.token, "GET", "/api/statistics/insights")).json as {
      premium: boolean;
      window: number;
      insights: Array<Record<string, unknown>>;
    };
    expect(body).toMatchObject({ premium: true, window: 30 });
    expect(body.insights.every((insight) => insight.locked === false)).toBe(true);
    // Noite 20/20 contra manhã 10/20 em 30 dias (marcas só nos últimos 20).
    expect(body.insights[0]).toMatchObject({ value: { kind: "compare", period: "evening", pct: 100 } });
    expect(body.insights[1]).toMatchObject({ id: "hardest_weekday", value: { kind: "hardest" } });
    // Cedo: todos os dias perfeitos; tarde: nenhum. P_late = 0 → só percentual, nunca Infinity.
    expect(body.insights[2]).toMatchObject({
      id: "early_start_impact",
      value: { kind: "percent", early_pct: 100, late_pct: 0 },
    });
    expect(body.insights[3]).toMatchObject({ id: "month_delta", ready: false, value: null });
    expect(JSON.stringify(body)).not.toMatch(/NaN|Infinity/);
  });

  it("outra conta não enxerga as marcas de ninguém", async () => {
    await seeded();
    const stranger = await h.createUser("Outra conta", { timeZone: "UTC" });
    const body = (await h.request(stranger.token, "GET", "/api/statistics/insights")).json;
    expect(body.observedDays).toBe(0);
    expect(body.insights[0]).toMatchObject({ id: "best_period", ready: false, value: null });
  });
});

describe("pausa herdada de ex-Premium (R2-34)", () => {
  it("conta que perdeu o Premium com pausa ativa vê a pausa e consegue encerrá-la", async () => {
    const user = await h.createUser("Ex-premium sintético", { timeZone: "UTC" });
    const insert = h.db.prepare("INSERT INTO streak_covers(user_id,local_date,kind) VALUES (?1,?2,'pause')");
    await h.db.batch([0, 1, 2].map((offset) => insert.bind(user.id, addDays(today(), offset))));
    const before = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(before.pause).toMatchObject({ allowed: false, days: [today(), addDays(today(), 1), addDays(today(), 2)] });
    const ended = await h.request(user.token, "DELETE", "/api/completion/account-streak/pause");
    expect(ended.status).toBe(200);
    expect(ended.json.pause).toMatchObject({ allowed: false, days: [] });
    expect(
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM streak_covers WHERE user_id = ?1 AND local_date >= ?2")
        .bind(user.id, today())
        .first(),
    ).toMatchObject({ n: 0 });
  });
});
