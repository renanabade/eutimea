// tests/invalidJson.test.ts: an invalid JSON body returns 400 as stable JSON, not plain text.
import { afterAll, beforeAll, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

it("malformed JSON: 400 { error: invalid_json }", async () => {
  const user = await h.createUser("Pessoa sintética", { timeZone: "America/Sao_Paulo" });
  const res = await h.requestRaw(user.token, "POST", "/api/friends/accept", "{nao é json");
  expect(res.status).toBe(400);
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(res.json).toEqual({ error: "invalid_json" });
});
