import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { assistantQuotaPeriod } from "../worker/lib/billing";
import { reserveDatabaseBudget } from "../worker/assistant/budget";
import type { Env } from "../worker/env";

let h: Harness;
afterEach(async () => {
  vi.useRealTimers();
  await h?.dispose();
});

const reply = async () => ({ choices: [{ message: { content: "Resposta sintética.", tool_calls: [] } }] });
async function setup(limit = "2") {
  h = await makeHarness({ AI: { run: reply }, ASSISTANT_FREE_TRIAL_USES: limit });
  return { user: await h.createUser() };
}
const send = (token: string, conversation_id: string, message = "Organize minha tarde") =>
  h.request(token, "POST", "/api/assistant/chat", { conversation_id, request_id: crypto.randomUUID(), message });
const counted = async (userId: string) =>
  (await h.db
    .prepare("SELECT COUNT(*) n FROM assistant_free_conversations WHERE user_id=?1")
    .bind(userId)
    .first<{ n: number }>())!.n;

describe("monthly Assistant quota on Free", () => {
  it("counts conversations, not messages, and the one after the limit gets 402 with the rollover date", async () => {
    const { user } = await setup();
    const first = (await h.request(user.token, "POST", "/api/assistant/conversations", {})).json.conversation
      .id as string;
    for (let i = 0; i < 3; i++) expect((await send(user.token, first)).status).toBe(200);
    const second = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    expect(second.status).toBe(201);
    const status = (await h.request(user.token, "GET", "/api/assistant/status")).json;
    expect(status).toMatchObject({
      access: false,
      entitlement: false,
      trial_remaining: 0,
      quota: { limit: 2, used: 2, remaining: 0 },
    });
    expect([...status.quota.conversations].sort()).toEqual([first, second.json.conversation.id].sort());

    const third = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    expect(third.status).toBe(402);
    expect(third.json).toEqual({ error: "quota_exceeded", reset_at: assistantQuotaPeriod().reset_at });
    // Conversations that already count stay open, and history remains readable.
    expect((await send(user.token, first, "Mais uma")).status).toBe(200);
    expect(
      (await h.request(user.token, "PATCH", `/api/assistant/conversations/${first}`, { title: "Tarde" })).status,
    ).toBe(200);
    expect((await h.request(user.token, "GET", "/api/assistant/conversations")).json.conversations).toHaveLength(2);
    expect((await h.request(user.token, "GET", `/api/assistant/conversations/${first}`)).json.messages).toHaveLength(8);
  });

  it("a conversation from an earlier month counts again in the new month, and another account's does not show", async () => {
    const { user } = await setup("1");
    const other = await h.createUser();
    const old = crypto.randomUUID();
    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO assistant_conversations(id,user_id,title,created_at,updated_at) VALUES (?1,?2,'','2000-01-10T00:00:00.000Z','2000-01-10T00:00:00.000Z')",
        )
        .bind(old, user.id),
      h.db
        .prepare("INSERT INTO assistant_free_conversations(user_id,period,conversation_id) VALUES (?1,'2000-01',?2)")
        .bind(user.id, old),
    ]);
    expect((await h.request(user.token, "GET", "/api/assistant/status")).json.quota).toMatchObject({
      used: 0,
      remaining: 1,
    });
    expect((await send(user.token, old)).status).toBe(200);
    expect((await h.request(user.token, "GET", "/api/assistant/status")).json.quota).toMatchObject({
      used: 1,
      remaining: 0,
      conversations: [old],
    });
    expect((await h.request(user.token, "POST", "/api/assistant/conversations", {})).status).toBe(402);
    expect((await h.request(other.token, "GET", "/api/assistant/conversations")).json.conversations).toHaveLength(0);
    expect((await send(other.token, old)).status).toBe(404);
  });

  it("the counter resets at the UTC month rollover", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-31T23:59:00.000Z"));
    const { user } = await setup("1");
    expect((await h.request(user.token, "POST", "/api/assistant/conversations", {})).status).toBe(201);
    const blocked = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    expect(blocked.json).toEqual({ error: "quota_exceeded", reset_at: "2026-11-01T00:00:00.000Z" });
    vi.setSystemTime(new Date("2026-11-01T00:00:01.000Z"));
    expect((await h.request(user.token, "POST", "/api/assistant/conversations", {})).status).toBe(201);
  });

  it("deleting the conversation does not give back the month's slot", async () => {
    const { user } = await setup("1");
    const id = (await h.request(user.token, "POST", "/api/assistant/conversations", {})).json.conversation.id as string;
    expect((await h.request(user.token, "DELETE", `/api/assistant/conversations/${id}`)).status).toBe(204);
    expect((await h.request(user.token, "POST", "/api/assistant/conversations", {})).status).toBe(402);
  });

  it("Free has a lower daily neuron ceiling than the subscriber", async () => {
    h = await makeHarness();
    const free = await h.createUser(),
      paid = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), paid.id)
      .run();
    const env = {
      DB: h.db,
      ASSISTANT_DAILY_NEURONS: "1000",
      ASSISTANT_USER_DAILY_NEURONS: "500",
      ASSISTANT_FREE_USER_DAILY_NEURONS: "100",
    } as Env;
    await expect(reserveDatabaseBudget(env, crypto.randomUUID(), "neurons", 150, free.id)).rejects.toMatchObject({
      resource: "user_neurons",
    });
    await expect(reserveDatabaseBudget(env, crypto.randomUUID(), "neurons", 150, paid.id)).resolves.toBeUndefined();
  });

  it("subscriber does not enter the quota", async () => {
    const { user } = await setup("1");
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), user.id)
      .run();
    for (let i = 0; i < 3; i++) {
      const id = (await h.request(user.token, "POST", "/api/assistant/conversations", {})).json.conversation
        .id as string;
      expect((await send(user.token, id)).status).toBe(200);
    }
    expect(await counted(user.id)).toBe(0);
    expect((await h.request(user.token, "GET", "/api/assistant/status")).json).toMatchObject({
      access: true,
      entitlement: true,
      quota: null,
    });
  });
});
