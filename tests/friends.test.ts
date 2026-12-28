// tests/friends.test.ts — amigos por convite (worker/routes/friends.ts, ARCHITECTURE §13): só quem
// aceita vira amigo, o amigo vê só número, nível e o dia, a privacidade esconde tudo, e ninguém
// mexe em amizade alheia.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { recordDuoWeeks } from "../worker/lib/friendWeek";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

const invite = async (token: string) => (await h.request(token, "POST", "/api/friends/invite")).json.token as string;
const list = async (token: string) => (await h.request(token, "GET", "/api/friends/list")).json.friends as any[];

describe("amigos", () => {
  it("convite, prévia pública, aceite e a lista dos dois lados", async () => {
    const ana = await h.createUser("Ana sintética", { timeZone: "America/Sao_Paulo" });
    const bia = await h.createUser("Bia sintética", { timeZone: "America/Sao_Paulo" });
    const token = await invite(ana.token);

    const preview = await h.request(null, "GET", `/api/friend-preview/${token}`);
    expect(preview.status).toBe(200);
    expect(preview.json).toEqual({ name: "Ana sintética", avatar: null });
    expect((await h.request(null, "GET", "/api/friend-preview/token-que-nao-existe-123")).status).toBe(404);

    expect((await h.request(bia.token, "POST", "/api/friends/accept", { token })).status).toBe(200);
    expect((await h.request(bia.token, "POST", "/api/friends/accept", { token })).status).toBe(200); // idempotente
    const ofBia = await list(bia.token);
    expect(ofBia).toHaveLength(1);
    // Só estas chaves: nada de item, título ou id de conta.
    expect(Object.keys(ofBia[0]).sort()).toEqual([
      "avatar",
      "hidden",
      "i_nudged",
      "id",
      "level",
      "name",
      "nudged_me",
      "streak",
      "today",
      "together",
      "week_together",
      "week_xp",
    ]);
    expect(ofBia[0]).toMatchObject({ name: "Ana sintética", hidden: false, streak: 0, today: false, week_xp: 0 });
    expect(await list(ana.token)).toHaveLength(1);
  });

  it("o link é persistente: convidar de novo devolve o mesmo, só rotate troca e invalida o antigo", async () => {
    const ana = await h.createUser("Ana sintética");
    const bia = await h.createUser("Bia sintética");
    const caio = await h.createUser("Caio sintético");
    const first = await invite(ana.token);
    const again = (await h.request(ana.token, "POST", "/api/friends/invite", {})).json.token as string;
    expect(again).toBe(first);
    expect((await h.request(null, "GET", `/api/friend-preview/${first}`)).status).toBe(200);
    expect((await h.request(null, "GET", `/api/friend-preview/${again}`)).status).toBe(200);
    expect((await h.request(ana.token, "POST", "/api/friends/accept", { token: first })).status).toBe(422);
    expect((await h.request(bia.token, "POST", "/api/friends/accept", { token: first })).status).toBe(200);

    const rotated = (await h.request(ana.token, "POST", "/api/friends/invite", { rotate: true })).json.token as string;
    expect(rotated).not.toBe(first);
    expect((await h.request(null, "GET", `/api/friend-preview/${first}`)).status).toBe(404);
    expect((await h.request(null, "GET", `/api/friend-preview/${rotated}`)).status).toBe(200);
    expect((await h.request(caio.token, "POST", "/api/friends/accept", { token: first })).status).toBe(404);
    expect(await invite(ana.token)).toBe(rotated);
    expect((await h.request(caio.token, "POST", "/api/friends/accept", { token: rotated })).status).toBe(200);
  });

  it("linha de antes do link guardado, ou deixada para trás por um Worker antigo, ganha um link novo válido", async () => {
    const ana = await h.createUser("Ana sintética");
    const legacy = await invite(ana.token);
    // Worker antigo trocou só o hash: o token guardado deixou de corresponder a ele.
    await h.db
      .prepare("UPDATE friend_invites SET token_hash = 'hash-de-outro-token' WHERE user_id = ?1")
      .bind(ana.id)
      .run();
    const fresh = await invite(ana.token);
    expect(fresh).not.toBe(legacy);
    expect((await h.request(null, "GET", `/api/friend-preview/${fresh}`)).status).toBe(200);
    expect(await invite(ana.token)).toBe(fresh);
    // Linha de antes da 0128, sem token guardado.
    await h.db.prepare("UPDATE friend_invites SET token = NULL WHERE user_id = ?1").bind(ana.id).run();
    const recreated = await invite(ana.token);
    expect((await h.request(null, "GET", `/api/friend-preview/${recreated}`)).status).toBe(200);
    expect(await invite(ana.token)).toBe(recreated);
  });

  it("com a privacidade ligada o amigo não vê sequência, nível nem o dia", async () => {
    const ana = await h.createUser("Ana sintética");
    const bia = await h.createUser("Bia sintética");
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    expect((await h.request(ana.token, "PATCH", "/api/auth/me", { friends_hidden: true })).status).toBe(200);
    expect((await list(bia.token))[0]).toMatchObject({
      hidden: true,
      streak: null,
      level: null,
      today: null,
      together: null,
      week_xp: null,
    });
    const id = (await list(bia.token))[0].id;
    expect((await h.request(bia.token, "POST", `/api/friends/${id}/nudge`)).status).toBe(409);
  });

  it("qualquer um dos dois desfaz; uma terceira conta não", async () => {
    const ana = await h.createUser("Ana sintética");
    const bia = await h.createUser("Bia sintética");
    const caio = await h.createUser("Caio sintético");
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    const id = (await list(ana.token))[0].id;
    expect((await h.request(caio.token, "DELETE", `/api/friends/${id}`)).status).toBe(404);
    expect(await list(ana.token)).toHaveLength(1);
    expect((await h.request(bia.token, "DELETE", `/api/friends/${id}`)).status).toBe(200);
    expect(await list(ana.token)).toHaveLength(0);
  });

  it("sem sessão as rotas de amigos recusam", async () => {
    expect((await h.request(null, "GET", "/api/friends/list")).status).toBe(401);
  });

  it("o XP da semana do amigo vem das marcas reais, mesmo que ele não tenha aberto o app", async () => {
    const ana = await h.createUser("Ana sintética", { timeZone: "UTC" });
    const bia = await h.createUser("Bia sintética", { timeZone: "UTC" });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    const today = new Date().toISOString().slice(0, 10);
    await h.db
      .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
      .bind(ana.id, `s|${today}|i`, today)
      .run();
    // Ana nunca abriu a própria sequência: a Bia já vê o XP da marca.
    const seen = (await list(bia.token))[0].week_xp;
    expect(seen).toBeGreaterThanOrEqual(5);
    // O número bate com o que a própria Ana vê ao abrir a sequência (que ainda pode somar missões).
    const own = (await h.request(ana.token, "GET", "/api/completion/account-streak")).json;
    expect(own.week_xp).toBeGreaterThanOrEqual(seen);
    expect((await list(bia.token))[0].week_xp).toBe(own.week_xp);
    // Marca de outra semana não entra: sem nada nesta semana, zero.
    const caio = await h.createUser("Caio sintético", { timeZone: "UTC" });
    await h.request(caio.token, "POST", "/api/friends/accept", { token: await invite(bia.token) });
    await h.db
      .prepare(
        "INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,'s|2020-01-06|i','2020-01-06',1)",
      )
      .bind(caio.id)
      .run();
    expect((await list(bia.token)).find((friend) => friend.name === "Caio sintético").week_xp).toBe(0);
  });

  it("desafio em dupla: 5 dias da semana com o mesmo amigo completam uma vez e rendem XP", async () => {
    const ana = await h.createUser("Ana sintética", { timeZone: "UTC" });
    const bia = await h.createUser("Bia sintética", { timeZone: "UTC" });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    const today = new Date().toISOString().slice(0, 10);
    const duo = async (token: string) => (await h.request(token, "GET", "/api/friends/list")).json.duo;
    const mark = (user: { id: string }, day: string) =>
      h.db
        .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
        .bind(user.id, `s|${day}|i`, day)
        .run();
    await mark(ana, today);
    expect(await duo(ana.token)).toMatchObject({ days: 0, target: 5, complete: false });
    await mark(bia, today);
    expect(await duo(ana.token)).toMatchObject({ days: 1, complete: false });
    // Ler a lista nunca grava o desafio.
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) AS n FROM duo_weeks WHERE user_id IN (?1, ?2)")
          .bind(ana.id, bia.id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
    expect((await list(ana.token))[0].week_together).toBe(1);
    // Completo fica gravado para a conta e entra no XP, mesmo que a amizade acabe depois.
    const monday = new Date(`${today}T12:00:00Z`);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const before = (await h.request(ana.token, "GET", "/api/completion/account-streak")).json;
    await h.db
      .prepare("INSERT INTO duo_weeks(user_id,week_start,completed_on) VALUES (?1,?2,?3)")
      .bind(ana.id, monday.toISOString().slice(0, 10), today)
      .run();
    expect(await duo(ana.token)).toMatchObject({ days: 5, complete: true });
    const after = (await h.request(ana.token, "GET", "/api/completion/account-streak")).json;
    expect(after.level.xp - before.level.xp).toBe(30);
    expect(after.week_xp - before.week_xp).toBe(30);
    expect((await duo(bia.token)).complete).toBe(false);
  });

  it("o desafio em dupla é gravado quando a marca entra, para os dois, e uma vez só", async () => {
    const ana = await h.createUser("Ana sintética", { timeZone: "UTC" });
    const bia = await h.createUser("Bia sintética", { timeZone: "UTC" });
    const caio = await h.createUser("Caio sintético", { timeZone: "UTC" });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    await h.request(caio.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    // Semana de 2026-03-02 (segunda) a 2026-03-08: Ana e Bia contam de segunda a sexta; Caio, só dois dias.
    const mark = (user: { id: string }, day: string) =>
      h.db
        .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
        .bind(user.id, `s|${day}|i`, day)
        .run();
    for (const day of ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"]) {
      await mark(ana, day);
      await mark(bia, day);
    }
    for (const day of ["2026-03-02", "2026-03-03"]) await mark(caio, day);
    const friday = new Date("2026-03-06T15:00:00Z");
    await recordDuoWeeks(h.db, ana.id, friday);
    await recordDuoWeeks(h.db, ana.id, friday);
    const rows = (
      await h.db
        .prepare("SELECT user_id, week_start FROM duo_weeks WHERE week_start = '2026-03-02' ORDER BY user_id")
        .all<{ user_id: string; week_start: string }>()
    ).results;
    expect(rows.map((row) => row.user_id).sort()).toEqual([ana.id, bia.id].sort());
    expect(rows.every((row) => row.week_start === "2026-03-02")).toBe(true);
  });

  it("sequência juntos conta os dias em que os dois contaram, e o cutucão vale uma vez por dia", async () => {
    const TZ = "America/Sao_Paulo";
    const ana = await h.createUser("Ana sintética", { timeZone: TZ });
    const bia = await h.createUser("Bia sintética", { timeZone: TZ });
    const caio = await h.createUser("Caio sintético", { timeZone: TZ });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const day = (n: number) => {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - n);
      return d.toISOString().slice(0, 10);
    };
    // Ana contou ontem e anteontem; Bia só ontem e há três dias: juntos = 1.
    for (const [user, back] of [
      [ana, 1],
      [ana, 2],
      [bia, 1],
      [bia, 3],
    ] as const) {
      await h.db
        .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
        .bind(user.id, `s|${day(back)}|i`, day(back))
        .run();
    }
    const friend = (await list(ana.token))[0];
    expect(friend.together).toBe(1);

    expect((await h.request(caio.token, "POST", `/api/friends/${friend.id}/nudge`)).status).toBe(404);
    expect((await h.request(ana.token, "POST", `/api/friends/${friend.id}/nudge`)).status).toBe(200);
    expect((await h.request(ana.token, "POST", `/api/friends/${friend.id}/nudge`)).status).toBe(200); // idempotente no dia
    expect((await list(ana.token))[0]).toMatchObject({ i_nudged: true, nudged_me: false });
    expect((await list(bia.token))[0]).toMatchObject({ nudged_me: true });
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM friend_nudges").first<{ n: number }>())?.n).toBe(1);
    // O service worker de quem foi cutucado só fica sabendo o tipo do aviso, nunca quem cutucou.
    expect((await h.request(bia.token, "GET", "/api/push/notice")).json).toEqual({ kind: "nudge" });
    expect((await h.request(ana.token, "GET", "/api/push/notice")).json).toEqual({ kind: "daily" });
    expect((await h.request(bia.token, "PATCH", "/api/auth/me", { nudge_push_off: true })).status).toBe(200);
    expect((await h.request(bia.token, "GET", "/api/auth/me")).json.user.nudge_push_off).toBe(true);

    // Quem já contou o dia não recebe cutucão.
    await h.db
      .prepare(
        "INSERT INTO account_streak_state(user_id,best,backfilled_at,last_credit_on) VALUES (?1,1,datetime('now'),?2) ON CONFLICT(user_id) DO UPDATE SET last_credit_on = excluded.last_credit_on",
      )
      .bind(ana.id, today)
      .run();
    const fromBia = (await list(bia.token))[0];
    expect((await h.request(bia.token, "POST", `/api/friends/${fromBia.id}/nudge`)).status).toBe(409);
  });

  it("avatar predefinido persiste só na própria conta e aparece para amigos e no convite", async () => {
    const ana = await h.createUser("Ana sintética");
    const bia = await h.createUser("Bia sintética");
    const token = await invite(ana.token);
    await h.request(bia.token, "POST", "/api/friends/accept", { token });

    expect((await h.request(ana.token, "PATCH", "/api/auth/me", { avatar: "invalid-id" })).status).toBe(400);
    const saved = await h.request(ana.token, "PATCH", "/api/auth/me", { avatar: "mountain" });
    expect(saved.status).toBe(200);
    expect(saved.json.user.avatar).toBe("mountain");

    expect((await h.request(ana.token, "GET", "/api/auth/me")).json.user.avatar).toBe("mountain");
    expect((await h.request(bia.token, "GET", "/api/auth/me")).json.user.avatar).toBeNull();
    expect((await h.request(null, "GET", `/api/friend-preview/${token}`)).json).toEqual({
      name: "Ana sintética",
      avatar: "mountain",
    });
    expect((await list(bia.token))[0].avatar).toBe("mountain");

    const cleared = await h.request(ana.token, "PATCH", "/api/auth/me", { avatar: null });
    expect(cleared.status).toBe(200);
    expect(cleared.json.user.avatar).toBeNull();
    expect((await list(bia.token))[0].avatar).toBeNull();
  });

  it("cutucão some de friends/list e account-streak assim que a conta conta o dia", async () => {
    const TZ = "America/Sao_Paulo";
    const ana = await h.createUser("Ana sintética", { timeZone: TZ });
    const bia = await h.createUser("Bia sintética", { timeZone: TZ });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const anaInBia = (await list(bia.token))[0];

    // Bia cutuca Ana antes de Ana marcar hoje.
    expect((await h.request(bia.token, "POST", `/api/friends/${anaInBia.id}/nudge`)).status).toBe(200);
    expect((await list(ana.token))[0]).toMatchObject({ nudged_me: true });
    expect((await h.request(ana.token, "GET", "/api/completion/account-streak")).json).toMatchObject({
      today_credited: false,
      nudged_by: ["Bia sintética"],
    });

    // Ana conta o dia hoje: faixa e indicadores de cutucão somem nos dois endpoints.
    await h.db
      .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
      .bind(ana.id, `s|${today}|h1`, today)
      .run();
    expect((await list(ana.token))[0]).toMatchObject({ nudged_me: false });
    expect((await h.request(ana.token, "GET", "/api/completion/account-streak")).json).toMatchObject({
      today_credited: true,
      nudged_by: [],
    });

    // Se desmarcar no mesmo dia, o cutucão volta a aparecer de forma coerente.
    await h.db.prepare("DELETE FROM streak_marks WHERE user_id = ?1 AND local_date = ?2").bind(ana.id, today).run();
    expect((await list(ana.token))[0]).toMatchObject({ nudged_me: true });
    expect((await h.request(ana.token, "GET", "/api/completion/account-streak")).json).toMatchObject({
      today_credited: false,
      nudged_by: ["Bia sintética"],
    });
  });
});
