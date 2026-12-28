import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});
it("returns the same pending response for new and existing addresses without exposing identity", async () => {
  h = await makeHarness();
  const body = { email: "signup@example.test", password: "corrente-azul-9" };
  const first = await h.request(null, "POST", "/api/auth/register", body);
  const second = await h.request(null, "POST", "/api/auth/register", { ...body, password: "different-secret-2026" });
  expect(first.status).toBe(201);
  expect(second.status).toBe(201);
  expect(first.json).toEqual({ verification_required: true });
  expect(second.json).toEqual(first.json);
  expect(
    (
      await h.db
        .prepare("SELECT COUNT(*) AS n FROM auth_identities WHERE email=?1")
        .bind(body.email)
        .first<{ n: number }>()
    )?.n,
  ).toBe(1);
});
it("checks captcha before revealing anything about an existing email", async () => {
  h = await makeHarness();
  const body = { email: "captcha@example.test", password: "corrente-azul-9" };
  await h.request(null, "POST", "/api/auth/register", body);
  const result = await h.requestWithEnv({ TURNSTILE_SECRET_KEY: "test" }, null, "POST", "/api/auth/register", body);
  expect(result.status).toBe(422);
  expect(result.json).toEqual({ error: "captcha_failed" });
});
it("keeps the validation code where installed clients read it (error.issues[0].message)", async () => {
  h = await makeHarness();
  const result = await h.request(null, "POST", "/api/auth/register", { email: "weak@example.test", password: "123" });
  expect(result.status).toBe(400);
  expect((result.json as { error: { issues: { message: string }[] } }).error.issues[0].message).toBe("weak_password");
});
