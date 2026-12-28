// A sequência não se deixa inflar: dia futuro ou de antes da conta não é marcado (R2-04), marcar e
// desmarcar não rende XP (R2-05), editar ou pausar uma prática hoje não reescreve o passado
// (R2-06) e congelamento comprado com XP não some quando o teto cai (A-06).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { sourceKey } from "../shared/keys";
import { fromIso, isoDate, weekOccurrenceKey } from "../shared/occurrence";
import { computeAccountStreak, programmedOn } from "../shared/accountStreak";
import { readAccountStreak } from "../worker/lib/accountStreak";

const TZ = "America/Sao_Paulo";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const shift = (iso: string, days: number) => {
  const d = fromIso(iso);
  d.setDate(d.getDate() + days);
  return isoDate(d);
};
const dayKey = (sourceId: string, day: string, itemId: string) => {
  const d = fromIso(day);
  return sourceKey(sourceId, weekOccurrenceKey(d, d.getDay()), itemId);
};
const dow = (day: string) => fromIso(day).getDay();

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function rhythm(user: TestUser, payload: Record<string, unknown> = {}) {
  const sourceId = randomUUID(),
    itemId = randomUUID();
  await h.db
    .prepare(
      "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1, ?2, 'rhythm', 'Ritmo', '{\"occurrence_granularity\":\"week\"}', 0)",
    )
    .bind(sourceId, user.id)
    .run();
  await h.db
    .prepare(
      "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at) VALUES (?1, ?2, ?3, 'Prática', ?4, 0, '2020-01-01 00:00:00')",
    )
    .bind(itemId, sourceId, user.id, JSON.stringify(payload))
    .run();
  return { sourceId, itemId };
}
const toggle = (user: TestUser, key: string, done: boolean) =>
  h.request(user.token, "POST", "/api/completion/toggle", { source_key: key, done });
const streak = async (user: TestUser) => (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
const count = async (sql: string, ...binds: unknown[]) =>
  (await h.db
    .prepare(sql)
    .bind(...binds)
    .first<{ n: number }>())!.n;

describe("R2-04 · dias que não podem ser marcados", () => {
  it("recusa amanhã e dia de antes da conta, sem XP, crédito nem histórico", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ }); // conta criada hoje
    const { sourceId, itemId } = await rhythm(user);
    const before = await streak(user);

    for (const day of [shift(today(), 1), shift(today(), -1)]) {
      const res = await toggle(user, dayKey(sourceId, day, itemId), true);
      expect(res.status, day).toBe(400);
      expect(res.json).toEqual({ error: "invalid_date" });
    }
    expect(await count("SELECT COUNT(*) AS n FROM completion_log WHERE user_id = ?1", user.id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM streak_marks WHERE user_id = ?1", user.id)).toBe(0);
    expect((await h.request(user.token, "GET", "/api/completion/history?days=7")).json.entries).toEqual([]);
    const after = await streak(user);
    expect(after).toMatchObject({ today_credited: false, today_counts: {}, week_xp: before.week_xp });
    expect(after.level.xp).toBe(before.level.xp);

    // Hoje continua aceito.
    expect((await toggle(user, dayKey(sourceId, today(), itemId), true)).status).toBe(200);
  });

  it("dia passado da semana pode ser marcado, mas não vira crédito nem XP de hoje", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    await h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(user.id).run();
    const { sourceId, itemId } = await rhythm(user);
    expect((await toggle(user, dayKey(sourceId, shift(today(), -3), itemId), true)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM streak_marks WHERE user_id = ?1", user.id)).toBe(0);
    expect(await streak(user)).toMatchObject({ today_credited: false, today_counts: {} });
    // Ontem (marca offline que chega hoje) continua creditando ontem.
    expect((await toggle(user, dayKey(sourceId, shift(today(), -1), itemId), true)).status).toBe(200);
    expect(
      (await h.db.prepare("SELECT local_date FROM streak_marks WHERE user_id = ?1").bind(user.id).all()).results,
    ).toEqual([{ local_date: shift(today(), -1) }]);
  });
});

describe("R2-05 · marcar e desmarcar não rende XP", () => {
  it("a marca grava o dia completo e as missões na hora; desmarcar desfaz tudo, inclusive no placar dos amigos", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const friend = await h.createUser("Amiga sintética", { timeZone: TZ });
    const token = (await h.request(user.token, "POST", "/api/friends/invite")).json.token as string;
    expect((await h.request(friend.token, "POST", "/api/friends/accept", { token })).status).toBe(200);
    const { sourceId, itemId } = await rhythm(user);
    const key = dayKey(sourceId, today(), itemId);
    const recognized = () =>
      count(
        "SELECT COUNT(*) AS n FROM rhythm_day_recognitions WHERE user_id = ?1 AND local_date = ?2",
        user.id,
        today(),
      );
    const missionsDone = () =>
      count(
        "SELECT COUNT(*) AS n FROM daily_missions WHERE user_id = ?1 AND local_date = ?2 AND done_at IS NOT NULL",
        user.id,
        today(),
      );
    const friendSees = async () =>
      ((await h.request(friend.token, "GET", "/api/friends/list")).json.friends as { week_xp: number }[])[0]!.week_xp;

    // Só a marca, sem abrir o Ritmo nem a sequência antes.
    expect((await toggle(user, key, true)).status).toBe(200);
    expect(await recognized()).toBe(1);
    expect(await missionsDone()).toBeGreaterThanOrEqual(2); // 30 XP e uma prática do Ritmo
    const marked = await streak(user);
    expect(marked.week_xp).toBeGreaterThanOrEqual(10 + 20 + 20);
    expect(await friendSees()).toBe(marked.week_xp);

    expect((await toggle(user, key, false)).status).toBe(200);
    expect(await recognized()).toBe(0);
    expect(await missionsDone()).toBe(0);
    const unmarked = await streak(user);
    expect(unmarked).toMatchObject({ week_xp: 0, today_credited: false, complete_days: 0 });
    expect(unmarked.level.xp).toBe(0);
    expect(unmarked.missions.every((mission: { done: boolean }) => !mission.done)).toBe(true);
    expect(await friendSees()).toBe(0);
    // A tela do Ritmo depois não traz o dia de volta.
    await h.request(user.token, "GET", `/api/completion/rhythm-streak?source_id=${sourceId}`);
    expect(await recognized()).toBe(0);
    expect((await streak(user)).week_xp).toBe(0);
  });

  it("o cartão da semana completado hoje volta atrás se hoje deixa de ter 2 missões", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const { sourceId, itemId } = await rhythm(user);
    const t = today();
    const monday = (() => {
      const d = fromIso(t);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      return isoDate(d);
    })();
    const key = dayKey(sourceId, t, itemId);
    expect((await toggle(user, key, true)).status).toBe(200);
    // O cartão que a marca de hoje fechou (os outros quatro dias, em qualquer dia da semana, são
    // simulados pela linha gravada hoje).
    await h.db
      .prepare("INSERT INTO weekly_cards(user_id,week_start,completed_on) VALUES (?1,?2,?3)")
      .bind(user.id, monday, t)
      .run();
    // Cartão de semana anterior não é tocado.
    await h.db
      .prepare("INSERT INTO weekly_cards(user_id,week_start,completed_on) VALUES (?1,?2,?3)")
      .bind(user.id, shift(monday, -7), shift(monday, -2))
      .run();
    expect((await toggle(user, key, false)).status).toBe(200);
    expect(
      (await h.db.prepare("SELECT week_start FROM weekly_cards WHERE user_id = ?1").bind(user.id).all()).results,
    ).toEqual([{ week_start: shift(monday, -7) }]);
    expect((await streak(user)).card).toMatchObject({ complete: false });
  });
});

describe("R2-06 · o passado não se reescreve", () => {
  /** Prática criada há 10 dias com os dias dados; créditos nos dias -3 e -2; ontem sem marca. */
  async function history(payload: Record<string, unknown>) {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const { sourceId, itemId } = await rhythm(user, payload);
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await h.db
      .prepare("UPDATE statistics_rhythm_item_events SET recorded_at = ?2 WHERE item_id = ?1")
      .bind(itemId, tenDaysAgo)
      .run();
    await h.db
      .prepare("UPDATE statistics_rhythm_source_events SET recorded_at = ?2 WHERE source_id = ?1")
      .bind(sourceId, tenDaysAgo)
      .run();
    for (const n of [-3, -2]) {
      const day = shift(today(), n);
      await h.db
        .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
        .bind(user.id, dayKey(sourceId, day, itemId), day)
        .run();
    }
    await h.db
      .prepare(
        "INSERT INTO account_streak_state(user_id,best,backfilled_at,processed_through) VALUES (?1,2,datetime('now'),?2)",
      )
      .bind(user.id, shift(today(), -2))
      .run();
    return { user, sourceId, itemId };
  }
  const yesterday = () => shift(today(), -1);
  const stateOf = (body: { week: { date: string; state: string }[] }, day: string) =>
    body.week.find((entry) => entry.date === day)?.state;

  it("(a) falhou ontem e hoje tirou o dia de ontem da prática: ontem continua contando contra", async () => {
    const { user, itemId } = await history({});
    const first = await streak(user);
    expect(stateOf(first, yesterday())).toBe("frozen");
    // Outra conta, mesma história, edita ANTES de qualquer leitura: o passado também não muda.
    const other = await history({});
    const allButYesterday = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== dow(yesterday()));
    await h.db
      .prepare("UPDATE source_items SET payload_json = ?2 WHERE id = ?1")
      .bind(other.itemId, JSON.stringify({ dow: allButYesterday }))
      .run();
    const edited = await streak(other.user);
    expect(stateOf(edited, yesterday())).toBe("frozen");
    expect(edited.current).toBe(first.current);
    await h.db
      .prepare("UPDATE source_items SET payload_json = ?2 WHERE id = ?1")
      .bind(itemId, JSON.stringify({ dow: allButYesterday }))
      .run();
    expect(stateOf(await streak(user), yesterday())).toBe("frozen");
  });

  it("(b) ontem era descanso e hoje a prática ganhou esse dia: ontem não vira dia perdido", async () => {
    const allButYesterday = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== dow(yesterday()));
    const { user, itemId } = await history({ dow: allButYesterday });
    await h.db
      .prepare("UPDATE source_items SET payload_json = ?2 WHERE id = ?1")
      .bind(itemId, JSON.stringify({ dow: [0, 1, 2, 3, 4, 5, 6] }))
      .run();
    const body = await streak(user);
    expect(stateOf(body, yesterday())).toBe("rest");
    expect(body.current).toBe(2);
    expect(body.freezes.available).toBe(2);
  });

  it("(c) pausou todas as práticas hoje: os dias pausados são descanso e ontem fica como era", async () => {
    const { user, itemId } = await history({});
    const before = await streak(user);
    expect(stateOf(before, yesterday())).toBe("frozen");
    await h.db.prepare("UPDATE source_items SET hidden = 1 WHERE id = ?1").bind(itemId).run();
    const paused = await streak(user);
    expect(stateOf(paused, yesterday())).toBe("frozen");
    // Três dias depois, sem marcar nada: os dias em pausa não gastam congelamento nem quebram.
    const later = await readAccountStreak(h.db, user.id, new Date(Date.now() + 3 * 86_400_000));
    const pausedDays = [0, 1, 2].map((n) => shift(today(), n));
    for (const day of pausedDays) expect(later.week.find((entry) => entry.date === day)?.state, day).toBe("rest");
    expect(later.freezesAvailable).toBe(paused.freezes.available);
    expect(later.current).toBe(paused.current);
  });

  it("conta sem nenhuma prática do Ritmo continua com todo dia programado", () => {
    expect(programmedOn([])("2026-11-04")).toBe(true);
  });
});

describe("A-06 · congelamento comprado com XP", () => {
  it("não some quando o teto cai de 5 para 2, e os ganhos são gastos antes dos comprados", () => {
    const t = "2026-11-20";
    const bought = ["2026-11-10", "2026-11-11", "2026-11-12"];
    const credited = new Set(Array.from({ length: 10 }, (_, i) => shift("2026-11-10", i)));
    const premium = computeAccountStreak({
      credited,
      programmed: programmedOn([]),
      today: t,
      windowDays: 30,
      freezeCap: 5,
      boughtFreezes: bought,
    });
    const free = computeAccountStreak({
      credited,
      programmed: programmedOn([]),
      today: t,
      windowDays: 30,
      freezeCap: 2,
      boughtFreezes: bought,
    });
    expect(premium.freezesAvailable).toBe(6); // 2 iniciais + 1 ganho no 7º dia + 3 comprados
    expect(free.freezesAvailable).toBe(5); // o teto grátis corta só os ganhos: 2 + 3 comprados
    const missed = new Set([...credited].filter((day) => day !== "2026-11-18"));
    const spent = computeAccountStreak({
      credited: missed,
      programmed: programmedOn([]),
      today: t,
      windowDays: 30,
      freezeCap: 2,
      boughtFreezes: bought,
      processedThrough: "2026-11-15",
    });
    expect(spent.newFreezes).toEqual(["2026-11-18"]);
    expect(spent.freezesAvailable).toBe(4);
  });
});
