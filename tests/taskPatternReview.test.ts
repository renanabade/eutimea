import { afterAll, beforeAll, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness({ CONTENT_KEK: randomBytes(32).toString("base64") });
});
afterAll(async () => {
  await h?.dispose();
});
async function seed() {
  const user = await h.createUser("Revisão sintética");
  const source = (await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Quadro sintético" }))
    .json.source;
  const item = (
    await h.request(user.token, "POST", `/api/sources/${source.id}/items`, { title: "Conteúdo privado sintético" })
  ).json.item;
  return { user, source, item };
}

it("review follow-up: source snapshots respect the requested page limit", async () => {
  const { user } = await seed();
  const page = await h.request(user.token, "POST", "/api/tasks/sync/pull", { limit: 1 });
  expect(page.status).toBe(200);
  expect(page.json.documents.length).toBeLessThanOrEqual(1);
});

it("review follow-up: source snapshots do not send versions beyond the requested window", async () => {
  const { user, source } = await seed();
  const initial = await h.request(user.token, "POST", "/api/tasks/sync/pull", {});
  await h.request(user.token, "PATCH", `/api/sources/${source.id}`, { title: "Depois da janela" });
  const page = await h.request(user.token, "POST", "/api/tasks/sync/pull", {
    after: 0,
    until: initial.json.until,
    limit: 1,
  });
  expect(page.status).toBe(200);
  expect(page.json.documents.every((doc: any) => doc.version <= page.json.until)).toBe(true);
});

it("review follow-up: a shared-source snapshot stays bounded and catches a concurrent edit in the next window", async () => {
  const owner = await seed();
  const extraItems = [];
  for (const title of ["Segunda", "Terceira", "Quarta"]) {
    extraItems.push(
      (await h.request(owner.user.token, "POST", `/api/sources/${owner.source.id}/items`, { title })).json.item,
    );
  }
  const member = await h.createUser("Pessoa que entra durante a revisão");
  const beforeJoin = await h.request(member.token, "POST", "/api/tasks/sync/pull", {});
  await h.db
    .prepare("INSERT INTO source_members(source_id,user_id,role) VALUES(?1,?2,'editor')")
    .bind(owner.source.id, member.id)
    .run();

  let page = await h.request(member.token, "POST", "/api/tasks/sync/pull", { after: beforeJoin.json.after, limit: 1 });
  const windowUntil = page.json.until;
  const seen: any[] = [];
  let changed = false;
  for (let pages = 0; pages < 20; pages += 1) {
    expect(page.status).toBe(200);
    expect(page.json.documents.length).toBeLessThanOrEqual(1);
    expect(page.json.until).toBe(windowUntil);
    expect(page.json.documents.every((doc: any) => doc.version <= windowUntil)).toBe(true);
    seen.push(...page.json.documents);
    if (!changed) {
      changed = true;
      await h.request(owner.user.token, "PATCH", `/api/sources/${owner.source.id}/items/${extraItems[2].id}`, {
        title: "Quarta alterada depois da janela",
      });
    }
    if (!page.json.has_more) break;
    page = await h.request(member.token, "POST", "/api/tasks/sync/pull", {
      after: page.json.after,
      until: windowUntil,
      limit: 1,
      ...(page.json.snapshot ? { snapshot: page.json.snapshot } : {}),
    });
  }
  expect(page.json.has_more).toBe(false);
  expect(seen.some((doc) => doc.id === owner.source.id)).toBe(true);
  expect(seen.filter((doc) => doc.resource === "item").length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(seen)).not.toContain("Quarta alterada depois da janela");

  const next = await h.request(member.token, "POST", "/api/tasks/sync/pull", { after: windowUntil });
  expect(
    next.json.documents.some(
      (doc: any) => doc.id === extraItems[2].id && doc.data?.title === "Quarta alterada depois da janela",
    ),
  ).toBe(true);
});

it("review: a conflict must not disclose an item from another account", async () => {
  const a = await seed(),
    b = await seed();
  const response = await h.request(a.user.token, "POST", "/api/tasks/sync/push", {
    type: "item.update",
    operation_id: randomUUID(),
    source_id: a.source.id,
    id: b.item.id,
    base_version: 999999,
    data: { title: "Tentativa sintética" },
  });
  expect(JSON.stringify(response.json)).not.toContain("Conteúdo privado sintético");
});

it("review: completing again after reopening must apply", async () => {
  const { user, source, item } = await seed();
  const key = `${source.id}|${item.id}|${item.id}`;
  let version: number | null = null;
  for (const done of [true, false, true]) {
    const response = await h.request(user.token, "POST", "/api/tasks/sync/push", {
      type: "completion.set",
      operation_id: randomUUID(),
      source_id: source.id,
      id: key,
      base_version: version,
      data: { source_key: key, done },
    });
    expect(response.json.status, `done=${done}, base=${version}`).toBe("applied");
    version = response.json.version;
  }
});

it("review: joining a source after initial sync must deliver its existing items", async () => {
  const a = await seed(),
    b = await seed();
  const initial = await h.request(b.user.token, "POST", "/api/tasks/sync/pull", {});
  await h.db
    .prepare("INSERT INTO source_members(source_id,user_id,role) VALUES(?1,?2,'editor')")
    .bind(a.source.id, b.user.id)
    .run();
  const next = await h.request(b.user.token, "POST", "/api/tasks/sync/pull", { after: initial.json.after });
  expect(next.json.accessible_source_ids).toContain(a.source.id);
  expect(next.json.documents.some((doc: any) => doc.id === a.item.id)).toBe(true);
});

it("review: hiding tasks from Today must update the local source document", async () => {
  const { user, source } = await seed();
  const initial = await h.request(user.token, "POST", "/api/tasks/sync/pull", {});
  expect((await h.request(user.token, "POST", `/api/sources/${source.id}/today`, { show: false })).status).toBe(200);
  const next = await h.request(user.token, "POST", "/api/tasks/sync/pull", { after: initial.json.after });
  expect(next.json.documents.find((doc: any) => doc.id === source.id)?.data.hide_today).toBe(true);
});
