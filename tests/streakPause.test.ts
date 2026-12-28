// Planned streak pause (ARCHITECTURE §13): Premium only, within the limit, and the paused day does not bring down
// the streak.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PAUSE_MAX_DAYS } from "../shared/accountStreak";
import { makeHarness, type Harness } from "./helpers/worker";

describe("planned streak pause", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => {
    await h.dispose();
  });

  const read = async (token: string) => (await h.request(token, "GET", "/api/completion/account-streak")).json;
  const pause = (token: string, body: unknown) =>
    h.request(token, "POST", "/api/completion/account-streak/pause", body);
  const premium = async (userId: string) => {
    await h.db
      .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES (?1,?2,'ai:assistant','manual')")
      .bind(crypto.randomUUID(), userId)
      .run();
  };
  const day = (offset: number) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };

  it("a free account sees the pause as a Premium feature and does not pause", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "UTC" });
    expect((await read(user.token)).pause).toMatchObject({ allowed: false, days: [], used: 0, limit: PAUSE_MAX_DAYS });
    const refused = await pause(user.token, { start: day(0), days: 3 });
    expect(refused.status).toBe(403);
    expect(refused.json).toEqual({ error: "premium_required" });
  });

  it("Premium pauses, respects the limit and ends", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "UTC" });
    await premium(user.id);
    const ok = await pause(user.token, { start: day(0), days: 3 });
    expect(ok.status).toBe(200);
    expect(ok.json.pause).toMatchObject({ allowed: true, days: [day(0), day(1), day(2)], used: 3 });
    expect((await pause(user.token, { start: day(5), days: PAUSE_MAX_DAYS })).json).toEqual({ error: "pause_limit" });
    expect((await pause(user.token, { start: day(-1), days: 2 })).status).toBe(400);
    expect((await pause(user.token, { start: day(0), days: 0 })).status).toBe(400);
    const ended = await h.request(user.token, "DELETE", "/api/completion/account-streak/pause");
    expect(ended.json.pause).toMatchObject({ days: [], used: 0 });
  });

  it("a paused day or one rescued by support does not bring down the streak", async () => {
    const user = await h.createUser("Pessoa sintética", { timeZone: "UTC" });
    await h.db
      .prepare("INSERT INTO sources(id,user_id,type,title) VALUES ('rit-' || ?1,?1,'rhythm','Ritmo')")
      .bind(user.id)
      .run()
      .catch(() => {});
    const insert = "INSERT INTO streak_marks(user_id,source_key,local_date,planned) VALUES (?1,?2,?3,1)";
    await h.db
      .prepare(insert)
      .bind(user.id, `s|${day(-2)}|a`, day(-2))
      .run();
    await h.db
      .prepare(insert)
      .bind(user.id, `s|${day(0)}|a`, day(0))
      .run();
    const before = await read(user.token);
    await h.db
      .prepare("INSERT INTO streak_covers(user_id,local_date,kind,note) VALUES (?1,?2,'support','teste')")
      .bind(user.id, day(-1))
      .run();
    const after = await read(user.token);
    expect(after.current).toBeGreaterThanOrEqual(before.current);
    expect(after.current).toBeGreaterThanOrEqual(2);
  });
});
