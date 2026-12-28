import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "../worker/index";
import type { Env } from "../worker/env";
import { makeHarness, type Harness } from "./helpers/worker";

const credentials = { email: "local-signup@example.test", password: "corrente-azul-9" };
const emailEnv = { EMAIL: { send: async () => ({ messageId: "synthetic-email" }) } };
const loopbackOrigins = ["http://localhost:8787", "http://127.0.0.1:8787", "http://[::1]:8787"];
let h: Harness;
let requestNumber = 0;

beforeEach(async () => {
  h = await makeHarness(emailEnv);
});
afterEach(async () => {
  await h?.dispose();
});

async function requestAt(origin: string, appEnv: string, path: string, body?: unknown, cookie?: string) {
  const response = await app.fetch(
    new Request(`${origin}/api/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "CF-Connecting-IP": `local-auth-${++requestNumber}`,
        ...(cookie ? { cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { DB: h.db, APP_ENV: appEnv, ...emailEnv } as Env,
  );
  return {
    status: response.status,
    headers: response.headers,
    json: (await response.json()) as {
      user?: { id: string; email: string; email_verified: boolean };
      verification_required?: boolean;
      error?: string;
    },
  };
}

async function pendingSignup() {
  const result = await requestAt("https://example.test", "test", "/register", credentials);
  expect(result.json).toEqual({ verification_required: true });
}

async function expectUsableSession(result: Awaited<ReturnType<typeof requestAt>>, origin: string) {
  expect(result.json.user).toMatchObject({ email: credentials.email, email_verified: true });
  expect(result.json.verification_required).toBeUndefined();
  const cookie = result.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toContain("eut_session=");
  const me = await requestAt(origin, "development", "/me", undefined, cookie);
  expect(me.status).toBe(200);
  expect(me.json.user?.id).toBe(result.json.user?.id);
  expect(me.json.user?.email_verified).toBe(true);
  const tokens = await h.db
    .prepare("SELECT COUNT(*) AS n FROM auth_tokens WHERE purpose = 'verify_signup'")
    .first<{ n: number }>();
  expect(tokens?.n).toBe(0);
}

describe("email confirmation in local development", () => {
  it.each(loopbackOrigins)("sign-up gets in without a code in development + %s", async (origin) => {
    const result = await requestAt(origin, "development", "/register", credentials);
    expect(result.status).toBe(201);
    await expectUsableSession(result, origin);
  });

  it.each(loopbackOrigins)(
    "login with the correct password releases a pending account in development + %s",
    async (origin) => {
      await pendingSignup();
      const result = await requestAt(origin, "development", "/login", credentials);
      expect(result.status).toBe(200);
      await expectUsableSession(result, origin);
    },
  );

  it.each([
    ...loopbackOrigins.map((origin) => ({ appEnv: "production", origin })),
    { appEnv: "development", origin: "https://example.test" },
    { appEnv: "development", origin: "https://localhost.example.test" },
    { appEnv: "test", origin: "http://localhost:8787" },
  ])("$appEnv + $origin keeps the sign-up pending and login without a session", async ({ appEnv, origin }) => {
    const registered = await requestAt(origin, appEnv, "/register", credentials);
    expect(registered.status).toBe(201);
    expect(registered.json).toEqual({ verification_required: true });
    expect(registered.headers.get("set-cookie")).toBeNull();
    const login = await requestAt(origin, appEnv, "/login", credentials);
    expect(login.status).toBe(403);
    expect(login.json).toEqual({ error: "email_verification_required" });
    expect(login.headers.get("set-cookie")).toBeNull();
    const user = await h.db
      .prepare("SELECT email_verified_at FROM users LIMIT 1")
      .first<{ email_verified_at: string | null }>();
    expect(user?.email_verified_at).toBeNull();
  });

  it("local development neither confirms nor creates a session with a wrong password", async () => {
    await pendingSignup();
    const wrongCredentials = { ...credentials, password: "senha-incorreta-2026" };
    const login = await requestAt(loopbackOrigins[0]!, "development", "/login", wrongCredentials);
    expect(login.status).toBe(401);
    expect(login.json).toEqual({ error: "invalid_credentials" });
    expect(login.headers.get("set-cookie")).toBeNull();
    const duplicate = await requestAt(loopbackOrigins[0]!, "development", "/register", wrongCredentials);
    expect(duplicate.json).toEqual({ verification_required: true });
    expect(duplicate.headers.get("set-cookie")).toBeNull();
    const user = await h.db
      .prepare("SELECT email_verified_at FROM users LIMIT 1")
      .first<{ email_verified_at: string | null }>();
    expect(user?.email_verified_at).toBeNull();
  });

  it("repeating a local sign-up with the correct password also opens the pending account", async () => {
    await pendingSignup();
    const result = await requestAt(loopbackOrigins[0]!, "development", "/register", credentials);
    expect(result.status).toBe(201);
    await expectUsableSession(result, loopbackOrigins[0]!);
  });
});
