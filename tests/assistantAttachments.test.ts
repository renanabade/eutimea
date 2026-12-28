import { afterEach, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import {
  uploadAttachment,
  attachmentBytes,
  inspectAttachment,
  listAttachments,
  linkAttachment,
} from "../worker/assistant/attachments";
import type { Env } from "../worker/env";
let h: Harness;
afterEach(async () => {
  await h?.dispose();
});
it("rejects disguised uploads before storage and keeps legitimate text encrypted and owner-only", async () => {
  h = await makeHarness({ ASSISTANT_FREE_TRIAL_USES: "10" });
  const a = await h.createUser(),
    b = await h.createUser();
  const conversation = await h.request(a.token, "POST", "/api/assistant/conversations", {});
  const objects = new Map<string, string>();
  const env = {
    DB: h.db,
    APP_ENV: "test",
    CONTENT_KEK: randomBytes(32).toString("base64"),
    ASSISTANT_FILES: {
      put: async (key: string, value: string) => {
        objects.set(key, value);
      },
      get: async (key: string) => (objects.has(key) ? { text: async () => objects.get(key)! } : null),
      delete: async (key: string) => {
        objects.delete(key);
      },
    },
  } as unknown as Env;
  for (const file of [
    new File(["MZ executable"], "photo.png", { type: "image/png" }),
    new File(["<svg onload='alert(1)'/>"], "photo.jpg", { type: "image/jpeg" }),
    new File(["not a PDF"], "plan.pdf", { type: "application/pdf" }),
    new File([new Uint8Array([255, 0, 1])], "plan.txt", { type: "text/plain" }),
    new File(["plain text"], "run.exe", { type: "text/plain" }),
  ])
    expect((await uploadAttachment(env, a.id, conversation.json.conversation.id, file)).ok).toBe(false);
  expect(objects.size).toBe(0);
  const content = "Synthetic study notes";
  const result = await uploadAttachment(
    env,
    a.id,
    conversation.json.conversation.id,
    new File([content], "notes.txt", { type: "text/plain" }),
  );
  expect(result.ok).toBe(true);
  const row = await h.db
    .prepare("SELECT id,content,content_enc FROM assistant_attachments")
    .first<{ id: string; content: string; content_enc: string }>();
  expect(row!.content).toBe("{}");
  expect(row!.content_enc).not.toContain(content);
  expect([...objects.values()][0]).not.toContain(content);
  expect(new TextDecoder().decode((await attachmentBytes(env, a.id, row!.id))!.bytes)).toBe(content);
  expect(await attachmentBytes(env, b.id, row!.id)).toBe(null);
  expect((await listAttachments(env, a.id)).map((x) => x.id)).toContain(row!.id);
  expect(await listAttachments(env, b.id)).toEqual([]);
  const area = await h.request(a.token, "POST", "/api/categories", { name: "Synthetic project" });
  expect((await linkAttachment(env, a.id, row!.id, area.json.category.id)).ok).toBe(true);
  await h.request(a.token, "POST", "/api/assistant/conversations", {});
  expect((await listAttachments(env, a.id, { area_id: area.json.category.id })).map((x) => x.id)).toEqual([row!.id]);
  expect(await listAttachments(env, b.id, { area_id: area.json.category.id })).toEqual([]);
  await h.db
    .prepare(
      "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<98) INSERT INTO assistant_attachments(id,user_id,conversation_id,object_key,mime,size,status,content,created_at) SELECT 'fixture-'||n,?1,?2,'fixture-'||n,'text/plain',1,'ready','{}','2026-01-01' FROM seq",
    )
    .bind(a.id, conversation.json.conversation.id)
    .run();
  const results = await Promise.all(
    [1, 2].map(() =>
      uploadAttachment(
        env,
        a.id,
        conversation.json.conversation.id,
        new File([content], "notes.txt", { type: "text/plain" }),
      ),
    ),
  );
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(objects.size).toBe(2);
  expect(
    await h.db.prepare("SELECT COUNT(*) FROM assistant_attachments WHERE user_id=?1").bind(a.id).first("COUNT(*)"),
  ).toBe(100);
});
it("stores a PDF without automatic AI calls and only extracts it within the shared budget", async () => {
  h = await makeHarness({ ASSISTANT_FREE_TRIAL_USES: "10" });
  const user = await h.createUser();
  const conversation = await h.request(user.token, "POST", "/api/assistant/conversations", {});
  let calls = 0;
  const objects = new Map<string, string>();
  const env = {
    DB: h.db,
    APP_ENV: "test",
    CONTENT_KEK: randomBytes(32).toString("base64"),
    AI: {
      toMarkdown: async () => {
        calls++;
        return { data: "Synthetic PDF content" };
      },
    },
    ASSISTANT_FILES: {
      put: async (key: string, value: string) => {
        objects.set(key, value);
      },
      get: async (key: string) => (objects.has(key) ? { text: async () => objects.get(key)! } : null),
      delete: async (key: string) => {
        objects.delete(key);
      },
    },
  } as unknown as Env;
  const uploaded = await uploadAttachment(
    env,
    user.id,
    conversation.json.conversation.id,
    new File(["%PDF-1.4\nsynthetic\n%%EOF"], "study.pdf", { type: "application/pdf" }),
  );
  expect(uploaded.ok).toBe(true);
  expect(calls).toBe(0);
  await expect(inspectAttachment(env, user.id, uploaded.attachment!.id)).rejects.toThrow("assistant_budget_exhausted");
  expect(calls).toBe(0);
  env.ASSISTANT_DAILY_NEURONS = "10000";
  const inspected = await inspectAttachment(env, user.id, uploaded.attachment!.id);
  expect(inspected.ok).toBe(true);
  expect(calls).toBe(1);
  expect(inspected.data.status).toBe("partial");
  expect(inspected.data.text).toContain("Synthetic PDF content");
  const again = await inspectAttachment(env, user.id, uploaded.attachment!.id);
  expect(again.ok).toBe(true);
  expect(calls).toBe(1);
});
