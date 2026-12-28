// tests/friends.test.ts: friends by invitation (worker/routes/friends.ts, ARCHITECTURE §13): only whoever accepts
// becomes a friend, the friend sees only the number, level and day, privacy hides everything, and nobody touches
// someone else's friendship.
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
  it("invitation, public preview, accept and the list on both sides", async () => {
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
    // Only these keys: no item, title or account id.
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

  it("the link is persistent: inviting again returns the same one, only rotate replaces and invalidates the old one", async () => {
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

  it("a row from before the stored link, or left behind by an old Worker, gets a new valid link", async () => {
    const ana = await h.createUser("Ana sintética");
    const legacy = await invite(ana.token);
    // An old Worker replaced only the hash: the stored token no longer matched it.
    await h.db
      .prepare("UPDATE friend_invites SET token_hash = 'hash-de-outro-token' WHERE user_id = ?1")
      .bind(ana.id)
      .run();
    const fresh = await invite(ana.token);
    expect(fresh).not.toBe(legacy);
    expect((await h.request(null, "GET", `/api/friend-preview/${fresh}`)).status).toBe(200);
    expect(await invite(ana.token)).toBe(fresh);
    // Row from before 0128, without a stored token.
    await h.db.prepare("UPDATE friend_invites SET token = NULL WHERE user_id = ?1").bind(ana.id).run();
    const recreated = await invite(ana.token);
    expect((await h.request(null, "GET", `/api/friend-preview/${recreated}`)).status).toBe(200);
    expect(await invite(ana.token)).toBe(recreated);
  });

  it("with privacy on the friend does not see streak, level or day", async () => {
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

  it("either of the two undoes it; a third account does not", async () => {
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

  it("without a session the friends routes reject", async () => {
    expect((await h.request(null, "GET", "/api/friends/list")).status).toBe(401);
  });

  it("the friend's weekly XP comes from real checks, even if they have not opened the app", async () => {
    const ana = await h.createUser("Ana sintética", { timeZone: "UTC" });
    const bia = await h.createUser("Bia sintética", { timeZone: "UTC" });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    const today = new Date().toISOString().slice(0, 10);
    await h.db
      .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
      .bind(ana.id, `s|${today}|i`, today)
      .run();
    // Ana never opened her own streak: Bia already sees the XP of the check.
    const seen = (await list(bia.token))[0].week_xp;
    expect(seen).toBeGreaterThanOrEqual(5);
    // The number matches what Ana herself sees when opening the streak (which may still add missions).
    const own = (await h.request(ana.token, "GET", "/api/completion/account-streak")).json;
    expect(own.week_xp).toBeGreaterThanOrEqual(seen);
    expect((await list(bia.token))[0].week_xp).toBe(own.week_xp);
    // A check from another week does not count: with nothing this week, zero.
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

  it("pair challenge: 5 days of the week with the same friend complete once and yield XP", async () => {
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
    // Reading the list never writes the challenge.
    expect(
      (
        await h.db
          .prepare("SELECT COUNT(*) AS n FROM duo_weeks WHERE user_id IN (?1, ?2)")
          .bind(ana.id, bia.id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
    expect((await list(ana.token))[0].week_together).toBe(1);
    // Completed is recorded for the account and goes into XP, even if the friendship ends later.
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

  it("the pair challenge is recorded when the check comes in, for both, and only once", async () => {
    const ana = await h.createUser("Ana sintética", { timeZone: "UTC" });
    const bia = await h.createUser("Bia sintética", { timeZone: "UTC" });
    const caio = await h.createUser("Caio sintético", { timeZone: "UTC" });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    await h.request(caio.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    // Week of 2026-03-02 (Monday) to 2026-03-08: Ana and Bia count Monday to Friday; Caio, only two days.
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

  it("shared streak counts the days both counted, and the nudge is valid once a day", async () => {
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
    // Ana counted yesterday and the day before; Bia only yesterday and three days ago: together = 1.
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
    expect((await h.request(ana.token, "POST", `/api/friends/${friend.id}/nudge`)).status).toBe(200); // idempotent within the day
    expect((await list(ana.token))[0]).toMatchObject({ i_nudged: true, nudged_me: false });
    expect((await list(bia.token))[0]).toMatchObject({ nudged_me: true });
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM friend_nudges").first<{ n: number }>())?.n).toBe(1);
    // The service worker of whoever was nudged only learns the type of notice, never who nudged.
    expect((await h.request(bia.token, "GET", "/api/push/notice")).json).toEqual({ kind: "nudge" });
    expect((await h.request(ana.token, "GET", "/api/push/notice")).json).toEqual({ kind: "daily" });
    expect((await h.request(bia.token, "PATCH", "/api/auth/me", { nudge_push_off: true })).status).toBe(200);
    expect((await h.request(bia.token, "GET", "/api/auth/me")).json.user.nudge_push_off).toBe(true);

    // Whoever has already counted the day receives no nudge.
    await h.db
      .prepare(
        "INSERT INTO account_streak_state(user_id,best,backfilled_at,last_credit_on) VALUES (?1,1,datetime('now'),?2) ON CONFLICT(user_id) DO UPDATE SET last_credit_on = excluded.last_credit_on",
      )
      .bind(ana.id, today)
      .run();
    const fromBia = (await list(bia.token))[0];
    expect((await h.request(bia.token, "POST", `/api/friends/${fromBia.id}/nudge`)).status).toBe(409);
  });

  it("a preset avatar persists only on one's own account and shows for friends and in the invitation", async () => {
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

  it("the nudge disappears from friends/list and account-streak as soon as the account counts the day", async () => {
    const TZ = "America/Sao_Paulo";
    const ana = await h.createUser("Ana sintética", { timeZone: TZ });
    const bia = await h.createUser("Bia sintética", { timeZone: TZ });
    await h.request(bia.token, "POST", "/api/friends/accept", { token: await invite(ana.token) });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const anaInBia = (await list(bia.token))[0];

    // Bia nudges Ana before Ana checks today.
    expect((await h.request(bia.token, "POST", `/api/friends/${anaInBia.id}/nudge`)).status).toBe(200);
    expect((await list(ana.token))[0]).toMatchObject({ nudged_me: true });
    expect((await h.request(ana.token, "GET", "/api/completion/account-streak")).json).toMatchObject({
      today_credited: false,
      nudged_by: ["Bia sintética"],
    });

    // Ana counts the day today: banner and nudge indicators disappear on both endpoints.
    await h.db
      .prepare("INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)")
      .bind(ana.id, `s|${today}|h1`, today)
      .run();
    expect((await list(ana.token))[0]).toMatchObject({ nudged_me: false });
    expect((await h.request(ana.token, "GET", "/api/completion/account-streak")).json).toMatchObject({
      today_credited: true,
      nudged_by: [],
    });

    // If unchecked on the same day, the nudge shows again consistently.
    await h.db.prepare("DELETE FROM streak_marks WHERE user_id = ?1 AND local_date = ?2").bind(ana.id, today).run();
    expect((await list(ana.token))[0]).toMatchObject({ nudged_me: true });
    expect((await h.request(ana.token, "GET", "/api/completion/account-streak")).json).toMatchObject({
      today_credited: false,
      nudged_by: ["Bia sintética"],
    });
  });
});
