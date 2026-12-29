// tests/retiredData.test.ts: GET /auth/retired-data: the redesign notice only appears for an account that has
// something stored in a retired tool, and the answer belongs to the session's account.
import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

it("says yes only for someone with data in a retired tool", async () => {
  const ana = await h.createUser("Ana sintética");
  const bia = await h.createUser("Bia sintética");
  expect((await h.request(null, "GET", "/api/auth/retired-data")).status).toBe(401);
  expect((await h.request(ana.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: false });
  // A Rhythm, a Workout and a Notebook page (tools in the interface) do not count; a Reading list (retired) does.
  expect((await h.request(ana.token, "POST", "/api/writing", { kind: "page", title: "Página" })).status).toBe(201);
  expect(
    (
      await h.request(ana.token, "POST", "/api/sources", {
        type: "rhythm",
        title: "Ritmo",
        config: {},
        category_ids: [],
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await h.request(ana.token, "POST", "/api/sources", {
        type: "workout",
        title: "Treino",
        config: { mode: "fixed" },
        category_ids: [],
      })
    ).status,
  ).toBe(201);
  expect((await h.request(ana.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: false });
  expect(
    (
      await h.request(ana.token, "POST", "/api/sources", {
        type: "reading_list",
        title: "Leitura",
        config: {},
        category_ids: [],
      })
    ).status,
  ).toBe(201);
  expect((await h.request(ana.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: true });
  expect((await h.request(bia.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: false });
  // The reading list stays in the database (export and sync), but GET /sources no longer lists it.
  const types = ((await h.request(ana.token, "GET", "/api/sources")).json.sources as { type: string }[]).map(
    (source) => source.type,
  );
  expect(types.sort()).toEqual(["rhythm", "workout"]);
});
