// tests/retiredData.test.ts — GET /auth/retired-data: o aviso da reforma só aparece para a conta que
// tem algo guardado numa ferramenta aposentada, e a resposta é da conta da sessão.
import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

it("diz sim só para quem tem dado numa ferramenta aposentada", async () => {
  const ana = await h.createUser("Ana sintética");
  const bia = await h.createUser("Bia sintética");
  expect((await h.request(null, "GET", "/api/auth/retired-data")).status).toBe(401);
  expect((await h.request(ana.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: false });
  // Um Ritmo (ferramenta que ficou) não conta; um Treino (aposentado) conta.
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
  expect((await h.request(ana.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: false });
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
  expect((await h.request(ana.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: true });
  expect((await h.request(bia.token, "GET", "/api/auth/retired-data")).json).toEqual({ has: false });
  // O Treino continua no banco (exportação e sync), mas GET /sources não o lista mais.
  const types = ((await h.request(ana.token, "GET", "/api/sources")).json.sources as { type: string }[]).map(
    (source) => source.type,
  );
  expect(types).toEqual(["rhythm"]);
});
