import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { advanceRun } from "../worker/assistant/runtime";
import { capability } from "../worker/assistant/catalog";
import { loadRun } from "../worker/assistant/store";
import type { Env } from "../worker/env";
import { sourceKey } from "../shared/keys";

let h: Harness;
afterEach(async () => {
  vi.useRealTimers();
  await h?.dispose();
});
const timezone = "America/Los_Angeles";
type Snapshot = {
  range: { from: string; to: string };
  routine_items: { item_id: string; done?: boolean }[];
  reading: { item_id: string }[];
  events: { date: string; title: string }[];
};
function liveSnapshot(messages: { role: string; content: string }[]): Snapshot | undefined {
  const message = messages.find((x) => x.content.startsWith("Current Today snapshot"));
  return message ? JSON.parse(message.content.slice(message.content.indexOf("\n") + 1)) : undefined;
}
/** O relógio dos testes é fixo em 2026-10: a conta precisa existir desde antes das semanas marcadas. */
const since2020 = (...users: TestUser[]) =>
  Promise.all(
    users.map((user) =>
      h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(user.id).run(),
    ),
  );
async function subscriber() {
  const user = await h.createUser("Synthetic reader", { timeZone: timezone });
  await since2020(user);
  await h.db
    .prepare("INSERT INTO entitlements(id,user_id,key,source) VALUES(?1,?2,'ai:assistant','test')")
    .bind(crypto.randomUUID(), user.id)
    .run();
  return user;
}
async function source(user: TestUser, type: string) {
  const response = await h.request(user.token, "POST", "/api/sources", { type, title: "Synthetic " + type });
  expect(response.status).toBe(201);
  return response.json.source.id as string;
}
async function item(user: TestUser, sourceId: string, kind: string, payload = {}) {
  const response = await h.request(user.token, "POST", `/api/sources/${sourceId}/items`, {
    title: "Synthetic " + kind,
    kind,
    payload,
  });
  expect(response.status).toBe(201);
  return response.json.item.id as string;
}
async function start(
  user: TestUser,
  conversationId: string,
  message = "What remains today?",
  authorization = "analyze",
) {
  const response = await h.request(user.token, "POST", "/api/assistant/runs", {
    conversation_id: conversationId,
    request_id: crypto.randomUUID(),
    message,
    authorization,
    viewer_tz: timezone,
  });
  expect(response.status).toBe(201);
  return response.json.run.id as string;
}
async function overview(user: TestUser) {
  const result = (await capability("get_today_overview")!.execute(
    {},
    { env: { DB: h.db, APP_ENV: "test" } as Env, userId: user.id, effectId: crypto.randomUUID(), timezone },
  )) as { ok: boolean; data: Snapshot };
  expect(result.ok).toBe(true);
  return result.data;
}
describe("durable assistant current local routine", () => {
  it("anchors the real inference to the viewer's local date while UTC is already on tomorrow", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-03T05:00:00Z"));
    let prompt = "";
    const ai = {
      run: async (_: string, input: { messages: { content: string }[] }) => {
        prompt = input.messages.map((message) => message.content).join("\n");
        return { response: "Synthetic question?" };
      },
    };
    h = await makeHarness({ AI: ai, ASSISTANT_V2: "1" });
    const user = await subscriber(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const runId = await start(user, conversation.json.conversation.id);
    await advanceRun(
      { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env,
      user.id,
      runId,
    );
    expect(prompt).toContain("Date: 2026-10-02");
    expect(prompt).toContain("Timezone: America/Los_Angeles");
  });

  it("refreshes the snapshot on a resumed turn, after UI completion and local midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-03T05:00:00Z"));
    const snapshots: (Snapshot | undefined)[] = [];
    const ai = {
      run: async (_: string, input: { messages: { role: string; content: string }[] }) => {
        snapshots.push(liveSnapshot(input.messages));
        return { response: "Synthetic question?" };
      },
    };
    h = await makeHarness({ AI: ai, ASSISTANT_V2: "1" });
    const user = await subscriber(),
      rhythmId = await source(user, "rhythm"),
      habitId = await item(user, rhythmId, "habit", { dow: [5, 6] });
    const readingId = await source(user, "reading_list"),
      bookId = await item(user, readingId, "book");
    const readingTrack = await h.request(user.token, "POST", `/api/reading/items/${bookId}/tracks`, {
      source_id: readingId,
      status: "reading",
    });
    expect(readingTrack.status).toBe(201);
    const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const runId = await start(user, conversation.json.conversation.id),
      env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    await advanceRun(env, user.id, runId);
    expect(snapshots[0]?.range).toEqual({ from: "2026-10-02", to: "2026-10-02" });
    expect(snapshots[0]?.routine_items).toEqual(
      expect.arrayContaining([expect.objectContaining({ item_id: habitId })]),
    );
    expect(snapshots[0]?.reading).toEqual(expect.arrayContaining([expect.objectContaining({ item_id: bookId })]));
    expect(
      (
        await h.request(user.token, "POST", "/api/completion/toggle", {
          source_key: sourceKey(rhythmId, "week-2026-09-28-dow-5", habitId),
          done: true,
        })
      ).status,
    ).toBe(200);
    expect(
      (await h.request(user.token, "POST", `/api/reading/tracks/${readingTrack.json.track.id}/finish`, {})).status,
    ).toBe(200);
    expect(
      (
        await h.request(user.token, "POST", `/api/assistant/runs/${runId}/resume`, {
          answer: "What remains with forty minutes?",
        })
      ).status,
    ).toBe(200);
    await advanceRun(env, user.id, runId);
    // Completed work stays visible as done, so "what do I have today" does not report it as missing.
    expect(snapshots[1]?.routine_items).toEqual(
      expect.arrayContaining([expect.objectContaining({ item_id: habitId, done: true })]),
    );
    expect(snapshots[1]?.reading).toEqual([]);
    vi.setSystemTime(new Date("2026-10-03T07:30:00Z"));
    expect(
      (await h.request(user.token, "POST", `/api/assistant/runs/${runId}/resume`, { answer: "And today now?" })).status,
    ).toBe(200);
    await advanceRun(env, user.id, runId);
    expect(snapshots[2]?.range).toEqual({ from: "2026-10-03", to: "2026-10-03" });
    expect(snapshots[2]?.routine_items).toEqual(
      expect.arrayContaining([expect.objectContaining({ item_id: habitId })]),
    );
  });

  it("refreshes after an assistant effect and excludes tomorrow's moved event", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-03T05:00:00Z"));
    const snapshots: (Snapshot | undefined)[] = [];
    let eventId = "",
      round = 0;
    const ai = {
      run: async (_: string, input: { messages: { role: string; content: string }[] }) => {
        snapshots.push(liveSnapshot(input.messages));
        const calls = [
          { name: "plan", arguments: { steps: [{ id: "move", description: "Move the appointment to tomorrow" }] } },
          { name: "discover", arguments: { names: ["update_event"] } },
          { name: "update_event", arguments: { event_id: eventId, date: "2026-10-03" } },
          {
            name: "finish",
            arguments: { message: "Moved. Anything else?", completed: ["move"], pending: [], question: true },
          },
        ];
        const call = calls[round++]!;
        return {
          choices: [
            { message: { tool_calls: [{ function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } },
          ],
        };
      },
    };
    h = await makeHarness({ AI: ai, ASSISTANT_V2: "1" });
    const user = await subscriber(),
      calendarId = await source(user, "calendar");
    const event = await h.request(user.token, "POST", "/api/agenda/events", {
      source_id: calendarId,
      title: "Synthetic appointment",
      date: "2026-10-02",
      start_time: "20:00",
      end_time: "20:30",
    });
    expect(event.status).toBe(201);
    eventId = event.json.event.id;
    const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const runId = await start(user, conversation.json.conversation.id, "Move my appointment to tomorrow", "organize"),
      env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    for (let i = 0; i < 3; i++) await advanceRun(env, user.id, runId);
    // Moving an existing event asks first.
    const asking = (await loadRun(env, user.id, runId))!;
    expect(asking.checkpoint.pause_reason).toBe("confirmation_required");
    expect(
      (
        await h.request(user.token, "POST", `/api/assistant/runs/${runId}/confirm`, {
          effect_id: asking.checkpoint.awaiting!.id,
          approve: true,
        })
      ).status,
    ).toBe(200);
    for (let i = 0; i < 2; i++) await advanceRun(env, user.id, runId);
    expect(snapshots[0]?.events).toEqual(expect.arrayContaining([expect.objectContaining({ date: "2026-10-02" })]));
    expect(snapshots[3]?.events).toEqual([]);
    expect((await loadRun(env, user.id, runId))!.checkpoint.effects).toHaveLength(1);
    expect(await h.db.prepare("SELECT date FROM agenda_events WHERE id=?1").bind(eventId).first("date")).toBe(
      "2026-10-03",
    );
  });

  it("pauses without inference or stale evidence when refreshing current state fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-03T05:00:00Z"));
    let inferences = 0;
    const ai = {
      run: async () => {
        inferences++;
        return { response: "Synthetic question?" };
      },
    };
    h = await makeHarness({ AI: ai, ASSISTANT_V2: "1" });
    const user = await subscriber(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const runId = await start(user, conversation.json.conversation.id),
      env = { DB: h.db, AI: ai, APP_ENV: "test", ASSISTANT_DAILY_NEURONS: "1000000" } as unknown as Env;
    await advanceRun(env, user.id, runId);
    expect((await loadRun(env, user.id, runId))!.checkpoint.routine_context).toBeDefined();
    await h.request(user.token, "POST", `/api/assistant/runs/${runId}/resume`, { answer: "Check current state again" });
    // Simulate a D1 read failure at the snapshot boundary; run persistence remains available.
    const prepare = h.db.prepare.bind(h.db);
    const failingDb = new Proxy(h.db, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            if (sql.includes("LEFT JOIN user_source_prefs p")) throw new Error("synthetic_read_failure");
            return prepare(sql);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await advanceRun({ ...env, DB: failingDb }, user.id, runId)).toBe("paused");
    } finally {
      errorLog.mockRestore();
    }
    expect(inferences).toBe(1);
    expect((await loadRun(env, user.id, runId))!.checkpoint.routine_context).toBeUndefined();
  });

  it("persists the snapshot inside the encrypted checkpoint and isolates other accounts", async () => {
    const kek = randomBytes(32).toString("base64"),
      ai = { run: async () => ({ response: "Synthetic question?" }) };
    h = await makeHarness({ AI: ai, ASSISTANT_V2: "1", CONTENT_KEK: kek });
    const user = await subscriber(),
      outsider = await h.createUser(),
      conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
    const runId = await start(user, conversation.json.conversation.id),
      env = {
        DB: h.db,
        AI: ai,
        CONTENT_KEK: kek,
        APP_ENV: "test",
        ASSISTANT_DAILY_NEURONS: "1000000",
      } as unknown as Env;
    expect(await advanceRun(env, user.id, runId)).toBe("waiting");
    expect((await loadRun(env, user.id, runId))!.checkpoint.routine_context?.snapshot).toMatchObject({
      range: { from: expect.any(String), to: expect.any(String) },
    });
    const raw = await h.db
      .prepare("SELECT checkpoint,checkpoint_enc,enc FROM assistant_runs WHERE id=?1")
      .bind(runId)
      .first<{ checkpoint: string; checkpoint_enc: string; enc: number }>();
    expect(raw).toMatchObject({ checkpoint: "{}", enc: 1 });
    expect(raw!.checkpoint_enc).toBeTruthy();
    expect((await h.request(outsider.token, "GET", `/api/assistant/runs/${runId}`)).status).toBe(404);
  });

  it("uses current personal tracks, preserving rereads and legacy highlighting", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-03T05:00:00Z"));
    h = await makeHarness();
    const user = await h.createUser(),
      readingId = await source(user, "reading_list");
    const bookId = await item(user, readingId, "book"),
      untouchedId = await item(user, readingId, "book");
    const started = await h.request(user.token, "POST", `/api/reading/items/${bookId}/tracks`, {
      source_id: readingId,
      status: "reading",
    });
    expect(started.status).toBe(201);
    expect((await overview(user)).reading.map((x) => x.item_id)).toEqual([bookId]);
    expect(
      (await h.request(user.token, "POST", `/api/reading/tracks/${started.json.track.id}/finish`, {})).status,
    ).toBe(200);
    expect((await overview(user)).reading).toEqual([]);
    const reread = await h.request(user.token, "POST", `/api/reading/items/${bookId}/tracks`, {
      source_id: readingId,
      status: "reading",
    });
    expect(reread.status).toBe(201);
    expect((await overview(user)).reading.map((x) => x.item_id)).toEqual([bookId]);
    expect(
      (await h.request(user.token, "PATCH", `/api/reading/tracks/${reread.json.track.id}`, { status: "paused" }))
        .status,
    ).toBe(200);
    expect((await overview(user)).reading).toEqual([]);
    expect(
      (
        await h.request(user.token, "POST", "/api/completion/flag", {
          source_key: sourceKey(readingId, untouchedId, untouchedId),
          flag: "highlight",
          value: "1",
        })
      ).status,
    ).toBe(200);
    expect((await overview(user)).reading.map((x) => x.item_id)).toEqual([untouchedId]);
  });

  it("sees shared completions but never another reader's personal tracks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-03T05:00:00Z"));
    h = await makeHarness();
    const owner = await h.createUser(),
      reader = await h.createUser(),
      stranger = await h.createUser();
    await since2020(owner, reader, stranger);
    const rhythmId = await source(owner, "rhythm"),
      habitId = await item(owner, rhythmId, "habit", { dow: [5] }),
      readingId = await source(owner, "reading_list"),
      bookId = await item(owner, readingId, "book");
    for (const id of [rhythmId, readingId])
      await h.db
        .prepare("INSERT INTO source_members(source_id,user_id,role) VALUES(?1,?2,'editor')")
        .bind(id, reader.id)
        .run();
    expect(
      (
        await h.request(owner.token, "POST", "/api/completion/toggle", {
          source_key: sourceKey(rhythmId, "week-2026-09-28-dow-5", habitId),
          done: true,
        })
      ).status,
    ).toBe(200);
    await h.request(owner.token, "POST", `/api/reading/items/${bookId}/tracks`, {
      source_id: readingId,
      status: "reading",
    });
    const result = await overview(reader);
    expect(result.routine_items).toEqual(
      expect.arrayContaining([expect.objectContaining({ item_id: habitId, done: true })]),
    );
    expect(result.reading).toEqual([]);
    const privateResult = await overview(stranger);
    expect(privateResult.routine_items).toEqual([]);
    expect(privateResult.reading).toEqual([]);
  });
});
