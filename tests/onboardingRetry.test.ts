import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
let h: Harness;
afterEach(async () => h?.dispose());
it("reuses the same source/template/item after a lost response without crossing accounts", async () => {
  h = await makeHarness();
  const a = await h.createUser(),
    b = await h.createUser();
  for (const [route, input] of [
    ["/api/sources", { type: "reading_list", title: "Leituras" }],
    ["/api/sources/from-template", { template_id: "home-cycle", title: "Casa" }],
  ] as const) {
    const body = { ...input, request_id: crypto.randomUUID() };
    const first = await h.request(a.token, "POST", route, body);
    expect(first.status).toBe(201);
    const second = await h.request(a.token, "POST", route, body);
    expect(second.json.source.id).toBe(first.json.source.id);
    const other = await h.request(b.token, "POST", route, body);
    expect(other.json.source.id).not.toBe(first.json.source.id);
  }
  const source = await h.request(a.token, "POST", "/api/sources", { type: "tasks", title: "Tarefas" });
  const body = { title: "Auditoria", kind: "task", request_id: crypto.randomUUID() };
  const one = await h.request(a.token, "POST", `/api/sources/${source.json.source.id}/items`, body);
  const two = await h.request(a.token, "POST", `/api/sources/${source.json.source.id}/items`, body);
  expect(two.json.item.id).toBe(one.json.item.id);
  expect((await h.request(b.token, "POST", `/api/sources/${source.json.source.id}/items`, body)).status).toBe(404);
});
it("deduplicates simultaneous retries of a template and item", async () => {
  h = await makeHarness();
  const user = await h.createUser();
  const body = { request_id: crypto.randomUUID(), template_id: "home-cycle", title: "Concorrência" };
  const results = await Promise.all([
    h.request(user.token, "POST", "/api/sources/from-template", body),
    h.request(user.token, "POST", "/api/sources/from-template", body),
  ]);
  expect(results.map((r) => r.status).every((s) => s === 200 || s === 201)).toBe(true);
  expect(results[0].json.source.id).toBe(results[1].json.source.id);
  const source = await h.request(user.token, "POST", "/api/sources", { type: "tasks", title: "Tasks" });
  const route = `/api/sources/${source.json.source.id}/items`,
    item = { request_id: crypto.randomUUID(), title: "Uma tarefa", kind: "task" };
  const writes = await Promise.all([
    h.request(user.token, "POST", route, item),
    h.request(user.token, "POST", route, item),
  ]);
  expect(writes.map((r) => r.status).every((s) => s === 200 || s === 201)).toBe(true);
  expect(writes[0].json.item.id).toBe(writes[1].json.item.id);
});
