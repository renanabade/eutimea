// tests/accountStreak.test.ts — a sequência da conta (ARCHITECTURE §13): a regra pura de datas e
// o crédito gravado pela rota real de marcação, com D1 de verdade.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { sourceKey } from "../shared/keys";
import { fromIso, isoDate, weekOccurrenceKey } from "../shared/occurrence";
import { computeAccountStreak, creditDate, markCredit, occurrenceDate, programmedOn } from "../shared/accountStreak";

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => shift(from, i));

const shift = (iso: string, days: number) => {
  const d = fromIso(iso);
  d.setDate(d.getDate() + days);
  return isoDate(d);
};

describe("regra", () => {
  it("lê a data da ocorrência por dia ou por semana do Ritmo", () => {
    expect(occurrenceDate("2026-11-02")).toBe("2026-11-02");
    expect(occurrenceDate("week-2026-11-02-dow-1")).toBe("2026-11-02"); // segunda
    expect(occurrenceDate("week-2026-11-02-dow-0")).toBe("2026-11-08"); // domingo fecha a semana
    expect(occurrenceDate("item-123")).toBeNull();
  });

  it("credita a ocorrência de hoje ou de ontem; o resto vai para o dia da marca", () => {
    expect(creditDate("2026-11-02", "2026-11-02")).toBe("2026-11-02");
    expect(creditDate("2026-11-01", "2026-11-02")).toBe("2026-11-01"); // offline, chegou hoje
    expect(creditDate("2026-10-25", "2026-11-02")).toBe("2026-11-02"); // antiga não reescreve o passado
    expect(creditDate("2026-11-05", "2026-11-02")).toBe("2026-11-02");
    expect(creditDate("item-123", "2026-11-02")).toBe("2026-11-02");
  });

  it("só o planejado sustenta: item de antes do dia, Ritmo e treino sempre, calendário nunca", () => {
    expect(markCredit({ sourceType: "tasks", itemKey: "a", itemCreatedOn: "2026-11-01", creditOn: "2026-11-02" })).toBe(
      "planned",
    );
    expect(markCredit({ sourceType: "tasks", itemKey: "a", itemCreatedOn: "2026-11-02", creditOn: "2026-11-02" })).toBe(
      "unplanned",
    );
    expect(markCredit({ sourceType: "workout", itemKey: "A", itemCreatedOn: null, creditOn: "2026-11-02" })).toBe(
      "planned",
    );
    expect(
      markCredit({ sourceType: "rhythm", itemKey: "p", itemCreatedOn: "2026-11-02", creditOn: "2026-11-02" }),
    ).toBe("planned");
    expect(
      markCredit({ sourceType: "calendar", itemKey: "e", itemCreatedOn: "2020-01-01", creditOn: "2026-11-02" }),
    ).toBeNull();
    expect(
      markCredit({ sourceType: "shopping", itemKey: "s", itemCreatedOn: "2020-01-01", creditOn: "2026-11-02" }),
    ).toBeNull();
  });

  it("dia de descanso do Ritmo é neutro, dia programado sem crédito quebra, hoje aberto não quebra", () => {
    const today = "2026-11-04"; // quarta
    // Ritmo só de segunda a sexta: sábado e domingo são neutros.
    const programmed = programmedOn([{ dow: [1, 2, 3, 4, 5], since: "2026-01-01" }]);
    const credited = new Set(["2026-10-30", "2026-11-02", "2026-11-03"]); // sex, seg, ter
    const streak = computeAccountStreak({ credited, programmed, today, windowDays: 30 });
    expect(streak.current).toBe(3);
    expect(streak.todayCredited).toBe(false);
    // Últimos 7 dias: qui (sem crédito, programado), sex, sáb e dom (descanso), seg, ter, hoje.
    expect(streak.week.map((d) => d.state)).toEqual([
      "missed",
      "credited",
      "rest",
      "rest",
      "credited",
      "credited",
      "open",
    ]);

    const broken = computeAccountStreak({
      credited: new Set(["2026-10-30", "2026-11-03"]),
      programmed,
      today,
      windowDays: 30,
    });
    expect(broken.current).toBe(1); // a segunda programada sem crédito quebrou
    expect(broken.best).toBe(1);
  });

  it("conta sem Ritmo tem todo dia programado; prática nova não cobra o passado", () => {
    const today = "2026-11-04";
    const noRhythm = computeAccountStreak({
      credited: new Set(["2026-11-01", "2026-11-03"]),
      programmed: programmedOn([]),
      today,
      windowDays: 30,
    });
    expect(noRhythm.current).toBe(1);
    const newPractice = computeAccountStreak({
      credited: new Set(["2026-11-03", "2026-11-04"]),
      programmed: programmedOn([{ dow: null, since: "2026-11-03" }]),
      today,
      windowDays: 30,
    });
    expect(newPractice.current).toBe(2);
  });
});

describe("congelamento e recuperação", () => {
  const today = "2026-11-20";
  const every = programmedOn([]);

  it("um dia perdido consome um congelamento e a sequência segue", () => {
    const credited = new Set([...days("2026-11-14", 3), "2026-11-18", "2026-11-19"]); // 17 perdido
    const streak = computeAccountStreak({
      credited,
      programmed: every,
      today,
      windowDays: 30,
      processedThrough: "2026-11-13",
    });
    expect(streak.newFreezes).toEqual(["2026-11-17"]);
    expect(streak.current).toBe(5);
    expect(streak.freezesAvailable).toBe(1);
  });

  it("o passado já apurado não ganha congelamento retroativo", () => {
    const credited = new Set([...days("2026-11-14", 3), "2026-11-18", "2026-11-19"]);
    const streak = computeAccountStreak({
      credited,
      programmed: every,
      today,
      windowDays: 30,
      processedThrough: "2026-11-19",
    });
    expect(streak.newFreezes).toEqual([]);
    expect(streak.current).toBe(2);
  });

  it("congelamentos acabam; sem eles, a quebra abre a recuperação de 3 dias", () => {
    const credited = new Set([...days("2026-11-10", 5), ...days("2026-11-16", 2)]); // 15 perdido
    const pending = computeAccountStreak({
      credited,
      programmed: every,
      today: "2026-11-18",
      windowDays: 30,
      processedThrough: "2026-11-01",
      freezeCap: 0,
    });
    expect(pending.current).toBe(2);
    expect(pending.recovery).toEqual({ missed: "2026-11-15", done: 2, needed: 3, streak: 5 });

    const done = computeAccountStreak({
      credited: new Set([...credited, "2026-11-18"]),
      programmed: every,
      today: "2026-11-18",
      windowDays: 30,
      processedThrough: "2026-11-01",
      freezeCap: 0,
    });
    expect(done.newRepairs).toEqual(["2026-11-15"]);
    expect(done.current).toBe(8);
    expect(done.recovery).toBeNull();

    // Releitura com o reparo gravado: mesmo número, nada novo a gravar.
    const replay = computeAccountStreak({
      credited: new Set([...credited, "2026-11-18"]),
      programmed: every,
      today: "2026-11-19",
      windowDays: 30,
      processedThrough: "2026-11-01",
      freezeCap: 0,
      bridged: new Map([["2026-11-15", "repair"]]),
    });
    expect(replay.current).toBe(8);
    expect(replay.newRepairs).toEqual([]);
  });

  it("a recuperação em andamento continua nas leituras dos dias seguintes", () => {
    const credited = new Set([...days("2026-11-10", 5), "2026-11-16"]); // 15 perdido
    for (const today of ["2026-11-16", "2026-11-17"]) {
      const streak = computeAccountStreak({
        credited,
        programmed: every,
        today,
        windowDays: 30,
        processedThrough: "2026-11-01",
        freezeCap: 0,
      });
      expect(streak.recovery).toMatchObject({ missed: "2026-11-15", done: 1 });
    }
  });

  it("uma segunda quebra antes de recuperar perde a chance", () => {
    const credited = new Set([...days("2026-11-10", 5), "2026-11-16"]); // 15 e 17 perdidos
    const streak = computeAccountStreak({
      credited,
      programmed: every,
      today: "2026-11-18",
      windowDays: 30,
      processedThrough: "2026-11-01",
      freezeCap: 0,
    });
    expect(streak.recovery).toBeNull();
    expect(streak.current).toBe(0);
  });

  it("sete dias seguidos rendem um congelamento, até o limite guardado", () => {
    const credited = new Set(days("2026-11-01", 14));
    expect(
      computeAccountStreak({ credited, programmed: every, today: "2026-11-15", windowDays: 30, freezeCap: 5 })
        .freezesAvailable,
    ).toBe(4);
    expect(
      computeAccountStreak({ credited, programmed: every, today: "2026-11-15", windowDays: 30, freezeCap: 2 })
        .freezesAvailable,
    ).toBe(2);
  });
});

describe("rota", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  const TZ = "America/Sao_Paulo";
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });

  async function sourceWithItem(userId: string, type: string, createdAt: string) {
    const sourceId = randomUUID(),
      itemId = randomUUID();
    await h.db
      .prepare(
        "INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1, ?2, ?3, 'Fonte', '{}', 0)",
      )
      .bind(sourceId, userId, type)
      .run();
    await h.db
      .prepare(
        "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at) VALUES (?1, ?2, ?3, 'Item', '{}', 0, ?4)",
      )
      .bind(itemId, sourceId, userId, createdAt)
      .run();
    return { sourceId, itemId };
  }
  const streak = async (token: string) =>
    (await h.request(token, "GET", "/api/completion/account-streak")).json as {
      current: number;
      best: number;
      today_credited: boolean;
      week: { date: string; state: string }[];
      today_counts: Record<string, number>;
    };
  const toggle = (token: string, key: string, done: boolean) =>
    h.request(token, "POST", "/api/completion/toggle", { source_key: key, done });
  /** XP das missões concluídas na resposta (variam com o sorteio do dia e a hora): 10 cada, +20 com as três. */
  const missionXp = (body: { missions: { done: boolean }[] }) => {
    const done = body.missions.filter((m) => m.done).length;
    return done * 10 + (done === 3 ? 20 : 0);
  };

  it("vincula a leitura do widget à conta autenticada e data o crédito", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const path = "/api/completion/account-streak";
    const mismatch = await h.request(user.token, "GET", path, undefined, { "X-Eutimea-Account": randomUUID() });
    expect(mismatch).toMatchObject({ status: 409, json: { error: "account_mismatch" } });
    const match = await h.request(user.token, "GET", path, undefined, { "X-Eutimea-Account": user.id });
    expect(match).toMatchObject({ status: 200, json: { today: today(), today_credited: false } });
  });

  it("marcar algo planejado credita hoje; desmarcar no mesmo dia retira", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const { sourceId, itemId } = await sourceWithItem(user.id, "tasks", "2020-01-01 00:00:00");
    const key = sourceKey(sourceId, itemId, itemId);
    expect((await streak(user.token)).today_credited).toBe(false);

    expect((await toggle(user.token, key, true)).status).toBe(200);
    expect(await streak(user.token)).toMatchObject({ current: 1, today_credited: true, today_counts: { tasks: 1 } });

    expect((await toggle(user.token, key, false)).status).toBe(200);
    expect(await streak(user.token)).toMatchObject({ current: 0, today_credited: false });
  });

  it("criar e marcar no mesmo dia não sustenta a sequência", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const { sourceId, itemId } = await sourceWithItem(user.id, "tasks", new Date().toISOString());
    await toggle(user.token, sourceKey(sourceId, itemId, itemId), true);
    expect((await streak(user.token)).today_credited).toBe(false);
    const row = await h.db
      .prepare("SELECT planned FROM streak_marks WHERE user_id = ?1")
      .bind(user.id)
      .first<{ planned: number }>();
    expect(row?.planned).toBe(0);
  });

  it("a marca de ontem que chega hoje conta ontem, e o histórico é reconstruído na primeira leitura", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const yesterday = shift(today(), -1);
    const list = await sourceWithItem(user.id, "list", "2020-01-01 00:00:00");
    // Histórico de antes da sequência existir: uma prática do Ritmo marcada anteontem.
    const rhythm = await sourceWithItem(user.id, "rhythm", "2020-01-01 00:00:00");
    const before = fromIso(shift(today(), -2));
    const oldKey = sourceKey(rhythm.sourceId, weekOccurrenceKey(before, before.getDay()), rhythm.itemId);
    await h.db
      .prepare(
        `INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)`,
      )
      .bind(
        oldKey,
        user.id,
        rhythm.sourceId,
        weekOccurrenceKey(before, before.getDay()),
        `${shift(today(), -2)}T15:00:00.000Z`,
      )
      .run();

    await toggle(user.token, sourceKey(list.sourceId, yesterday, list.itemId), true);
    const result = await streak(user.token);
    expect(result.today_credited).toBe(false);
    expect(result.current).toBe(2); // anteontem (reconstruído) e ontem (offline); hoje segue aberto
  });

  it("a sequência de uma conta não aparece na outra, nem a outra desmarca o que não acessa", async () => {
    const owner = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const other = await h.createUser("Outra pessoa sintética", { timeZone: TZ });
    const tasks = await sourceWithItem(owner.id, "tasks", "2020-01-01 00:00:00");
    await toggle(owner.token, sourceKey(tasks.sourceId, tasks.itemId, tasks.itemId), true);
    expect((await streak(owner.token)).current).toBe(1);
    expect((await streak(other.token)).current).toBe(0);
    expect((await toggle(other.token, sourceKey(tasks.sourceId, tasks.itemId, tasks.itemId), false)).status).toBe(404);
    expect((await streak(owner.token)).current).toBe(1);
  });

  it("o dia perdido depois da última leitura é congelado e fica gravado", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const t = today();
    const credit = [-5, -4, -3, -1].map((n) => shift(t, n));
    for (const day of credit) {
      await h.db
        .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
        .bind(user.id, `s|${day}|i`, day)
        .run();
    }
    await h.db
      .prepare(
        "INSERT INTO account_streak_state(user_id,best,backfilled_at,processed_through) VALUES (?1,3,datetime('now'),?2)",
      )
      .bind(user.id, shift(t, -3))
      .run();
    const first = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(first.current).toBe(4);
    expect(first.freezes).toEqual({ available: 1, cap: 2 });
    const rows = (
      await h.db.prepare("SELECT local_date, kind FROM streak_freezes WHERE user_id = ?1").bind(user.id).all()
    ).results;
    expect(rows).toEqual([{ local_date: shift(t, -2), kind: "freeze" }]);
    const again = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(again).toMatchObject({ current: 4, freezes: { available: 1, cap: 2 } });
  });

  it("o nível sobe com o XP, a primeira leitura não anuncia subida e o nível não cai", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const t = today();
    // 9 dias de uma prática do Ritmo no passado: 90 XP, nível 1.
    for (let n = 1; n <= 9; n++) {
      const day = shift(t, -n);
      await h.db
        .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
        .bind(user.id, `gone|${day}|p`, day)
        .run();
    }
    await h.db
      .prepare("INSERT INTO account_streak_state(user_id,best,backfilled_at) VALUES (?1,9,datetime('now'))")
      .bind(user.id)
      .run();
    const first = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(first.level).toMatchObject({ level: 1, up_today: false });
    expect(first.level.xp).toBe(45 + 50 + missionXp(first)); // fonte apagada: 5 por marca; marco de 7 dias: 50

    // 11 tarefas planejadas hoje somam 55: com as marcas antigas e o marco, 150 XP sem contar as missões.
    const { sourceId } = await sourceWithItem(user.id, "tasks", "2020-01-01 00:00:00");
    for (let n = 0; n < 11; n++) {
      const itemId = randomUUID();
      await h.db
        .prepare(
          "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at) VALUES (?1, ?2, ?3, 'Item', '{}', 0, '2020-01-01 00:00:00')",
        )
        .bind(itemId, sourceId, user.id)
        .run();
      await toggle(user.token, sourceKey(sourceId, itemId, itemId), true);
    }
    const up = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(up.level).toMatchObject({ level: 2, up_today: true });
    expect(up.level.xp).toBe(150 + missionXp(up));

    // Desmarcar hoje tira XP, mas o nível alcançado fica.
    const last = (await h.db
      .prepare("SELECT source_key FROM streak_marks WHERE user_id = ?1 AND local_date = ?2 LIMIT 1")
      .bind(user.id, t)
      .first<{ source_key: string }>())!;
    await toggle(user.token, last.source_key, false);
    const after = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    // Missão concluída não volta atrás; o nível alcançado fica.
    expect(after.level).toMatchObject({ level: 2 });
    expect(after.level.xp).toBe(145 + missionXp(after));
  });

  it("o marco de 7 dias é anunciado, rende 50 XP e fica depois da quebra", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const t = today();
    for (let n = 1; n <= 7; n++) {
      const day = shift(t, -n);
      await h.db
        .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
        .bind(user.id, `gone|${day}|p`, day)
        .run();
    }
    await h.db
      .prepare("INSERT INTO account_streak_state(user_id,best,backfilled_at) VALUES (?1,7,datetime('now'))")
      .bind(user.id)
      .run();
    const reached = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(reached.milestones).toEqual({ achieved: [7], today: 7, next: 14 });
    expect(reached.level.xp).toBe(35 + 50 + missionXp(reached));

    await h.db.prepare("DELETE FROM streak_marks WHERE user_id = ?1").bind(user.id).run();
    const broken = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(broken.current).toBe(0);
    expect(broken.milestones.achieved).toEqual([7]);
    expect(broken.level.xp).toBe(50 + missionXp(broken));
    const other = await h.createUser("Outra pessoa", { timeZone: TZ });
    expect((await h.request(other.token, "GET", "/api/completion/account-streak")).json.milestones).toEqual({
      achieved: [],
      today: null,
      next: 7,
    });
  });

  it("leitura registrada conta na sequência e dá 5 XP; lançamento no Financeiro dá 3 XP sem contar", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const t = today();
    const { sourceId, itemId } = await sourceWithItem(user.id, "reading_list", "2020-01-01 00:00:00");
    const trackId = randomUUID();
    await h.db
      .prepare(
        "INSERT INTO reading_tracks(id,user_id,source_id,item_id,status,started_at,created_at,updated_at) VALUES (?1,?2,?3,?4,'reading',?5,?5,?5)",
      )
      .bind(trackId, user.id, sourceId, itemId, new Date().toISOString())
      .run();
    await h.db
      .prepare(
        "INSERT INTO reading_daily_entries(user_id,track_id,local_date,page,created_at,updated_at) VALUES (?1,?2,?3,42,?4,?4)",
      )
      .bind(user.id, trackId, t, new Date().toISOString())
      .run();
    const read = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(read).toMatchObject({ current: 1, today_credited: true, today_counts: { reading: 1 } });
    expect(read.level.xp).toBe(5 + missionXp(read));

    const bookId = randomUUID(),
      accountId = randomUUID();
    await h.db
      .prepare("INSERT INTO finance_books(id,user_id,currency) VALUES (?1,?2,'BRL')")
      .bind(bookId, user.id)
      .run();
    await h.db
      .prepare("INSERT INTO finance_accounts(id,user_id,book_id,kind) VALUES (?1,?2,?3,'checking')")
      .bind(accountId, user.id, bookId)
      .run();
    await h.db
      .prepare(
        "INSERT INTO finance_transactions(id,user_id,book_id,kind,amount_cents,occurred_on,account_id) VALUES (?1,?2,?3,'expense',1000,?4,?5)",
      )
      .bind(randomUUID(), user.id, bookId, t, accountId)
      .run();
    const both = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(both.level.xp).toBe(8 + missionXp(both));
    expect(both.today_counts).toEqual({ reading: 1 });
  });

  it("só lançamento no Financeiro não acende o dia", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const bookId = randomUUID(),
      accountId = randomUUID();
    await h.db
      .prepare("INSERT INTO finance_books(id,user_id,currency) VALUES (?1,?2,'BRL')")
      .bind(bookId, user.id)
      .run();
    await h.db
      .prepare("INSERT INTO finance_accounts(id,user_id,book_id,kind) VALUES (?1,?2,?3,'checking')")
      .bind(accountId, user.id, bookId)
      .run();
    await h.db
      .prepare(
        "INSERT INTO finance_transactions(id,user_id,book_id,kind,amount_cents,occurred_on,account_id) VALUES (?1,?2,?3,'expense',1000,?4,?5)",
      )
      .bind(randomUUID(), user.id, bookId, today(), accountId)
      .run();
    const result = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(result).toMatchObject({ current: 0, today_credited: false });
    expect(result.level.xp).toBe(3 + missionXp(result));
  });

  it("escrever no Caderno dá 3 XP por dia a quem escreveu, sem acender o dia; renomear não conta", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const xpOf = async () => {
      const r = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
      return { r, xp: r.level.xp - missionXp(r) };
    };
    const created = await h.request(user.token, "POST", "/api/writing", { kind: "page", title: "Título" });
    expect(created.status).toBe(201);
    const pageId = created.json.page.id as string;
    expect((await xpOf()).xp).toBe(0);
    expect((await h.request(user.token, "PATCH", `/api/writing/${pageId}`, { title: "Outro" })).status).toBe(200);
    expect((await xpOf()).xp).toBe(0);
    expect((await h.request(user.token, "PATCH", `/api/writing/${pageId}`, { body: "um dia" })).status).toBe(200);
    expect((await h.request(user.token, "PATCH", `/api/writing/${pageId}`, { body: "um dia, de novo" })).status).toBe(
      200,
    );
    const pushed = await h.request(user.token, "POST", "/api/writing/sync/push", {
      operation_id: randomUUID(),
      id: randomUUID(),
      type: "page.create",
      base_version: null,
      data: { kind: "page", body: "outra página" },
    });
    expect(pushed.json.status).toBe("applied");
    const { r, xp } = await xpOf();
    expect(xp).toBe(3);
    expect(r).toMatchObject({ current: 0, today_credited: false });
    const other = await h.createUser("Outra pessoa", { timeZone: TZ });
    const otherRead = (await h.request(other.token, "GET", "/api/completion/account-streak")).json;
    expect(otherRead.level.xp - missionXp(otherRead)).toBe(0);
  });

  it("as missões do dia ficam gravadas e a de XP conclui com 30 XP, rendendo 10", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const { sourceId } = await sourceWithItem(user.id, "tasks", "2020-01-01 00:00:00");
    const first = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(first.missions).toHaveLength(3);
    expect(first.missions[0]).toMatchObject({ kind: "xp", target: 30, progress: 0, done: false });
    const saved = (
      await h.db.prepare("SELECT kind FROM daily_missions WHERE user_id = ?1 ORDER BY slot").bind(user.id).all()
    ).results;
    expect(saved.map((row: any) => row.kind)).toEqual(first.missions.map((m: any) => m.kind));

    // Seis tarefas planejadas hoje: 30 XP, missão de XP feita (+10), e a de tarefa se tiver saído.
    for (let n = 0; n < 6; n++) {
      const itemId = randomUUID();
      await h.db
        .prepare(
          "INSERT INTO source_items (id, source_id, user_id, title, payload_json, position, created_at) VALUES (?1, ?2, ?3, 'Item', '{}', 0, '2020-01-01 00:00:00')",
        )
        .bind(itemId, sourceId, user.id)
        .run();
      await toggle(user.token, sourceKey(sourceId, itemId, itemId), true);
    }
    const after = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(after.missions[0]).toMatchObject({ kind: "xp", progress: 30, done: true });
    expect(after.level.xp).toBe(30 + missionXp(after));
    // As missões não mudaram entre as leituras.
    expect(after.missions.map((m: any) => m.kind)).toEqual(first.missions.map((m: any) => m.kind));
  });

  it("o cartão da semana completa com 5 dias de 2+ missões, fica gravado e rende 50 XP", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: TZ });
    const t = today();
    const d = fromIso(t);
    const monday = shift(t, -((d.getDay() + 6) % 7));
    for (let n = 0; n < 5; n++) {
      for (const slot of [0, 1]) {
        await h.db
          .prepare(
            "INSERT INTO daily_missions(user_id,local_date,slot,kind,target,done_at) VALUES (?1,?2,?3,'early',1,datetime('now'))",
          )
          .bind(user.id, shift(monday, n), slot)
          .run();
      }
    }
    const result = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(result.card).toEqual({ days: 5, target: 5, complete: true });
    const rows = (await h.db.prepare("SELECT week_start FROM weekly_cards WHERE user_id = ?1").bind(user.id).all())
      .results;
    expect(rows).toEqual([{ week_start: monday }]);
    // 5 dias × 2 missões × 10 XP + 50 do cartão (as missões de hoje, se hoje estiver fora dos 5, somam à parte).
    expect(result.level.xp).toBeGreaterThanOrEqual(100 + 50);
    const again = (await h.request(user.token, "GET", "/api/completion/account-streak")).json;
    expect(again.level.xp).toBe(result.level.xp);
  });
});
