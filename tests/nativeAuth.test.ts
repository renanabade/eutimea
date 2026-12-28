import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";
let h: Harness;
afterEach(async () => {
  await h?.dispose();
});
it("requires a browser session and exchanges a single-use challenge-bound code for an HttpOnly session", async () => {
  h = await makeHarness();
  const user = await h.createUser();
  const verifier = "a".repeat(64),
    challenge = await hashToken(verifier),
    state = crypto.randomUUID();
  expect((await h.request(null, "POST", "/api/auth/native/authorize", { challenge, state })).status).toBe(401);
  const authorize = await h.request(user.token, "POST", "/api/auth/native/authorize", { challenge, state });
  expect(authorize.status).toBe(200);
  const url = new URL(authorize.json.url);
  expect(url.protocol).toBe("com.eutimea.app:");
  expect(url.searchParams.get("state")).toBe(state);
  const code = url.searchParams.get("code");
  expect((await h.request(null, "POST", "/api/auth/native/exchange", { code, verifier: "b".repeat(64) })).status).toBe(
    400,
  );
  const exchanged = await h.request(null, "POST", "/api/auth/native/exchange", { code, verifier });
  expect(exchanged.status).toBe(200);
  expect(exchanged.headers.get("set-cookie")).toContain("HttpOnly");
  expect((await h.request(null, "POST", "/api/auth/native/exchange", { code, verifier })).status).toBe(400);
});
it("rejects an expired native authorization without creating a session", async () => {
  h = await makeHarness();
  const user = await h.createUser();
  const verifier = "c".repeat(64);
  const issued = await h.request(user.token, "POST", "/api/auth/native/authorize", {
    challenge: await hashToken(verifier),
    state: crypto.randomUUID(),
  });
  const code = new URL(issued.json.url).searchParams.get("code");
  await h.db.prepare("UPDATE native_auth_codes SET expires_at=0").run();
  expect((await h.request(null, "POST", "/api/auth/native/exchange", { code, verifier })).status).toBe(400);
});
