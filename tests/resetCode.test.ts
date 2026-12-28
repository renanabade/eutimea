// tests/resetCode.test.ts — "Esqueci a senha" por código no app (#82). O link da web segue em
// tests/resetRecovery.test.ts e tests/resetRequestCooldown.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const PASSWORD = "corrente-azul-9";
const NEW_PASSWORD = "outra-trilha-42";
const NATIVE = { "X-Eutimea-Client": "native" };

async function setup() {
  const outbox: { to: string; text: string; subject: string }[] = [];
  const h = await makeHarness({
    GOOGLE_CLIENT_ID: "google-client-test",
    EMAIL: {
      send: async (message: { to: string; text: string; subject: string }) => {
        outbox.push(message);
        return { messageId: "email-test" };
      },
    },
  });
  const codeFor = async (to: string) => {
    await vi.waitFor(() =>
      expect(outbox.some((message) => message.to === to && /senha|password/i.test(message.subject))).toBe(true),
    );
    return [...outbox]
      .reverse()
      .find((message) => message.to === to)!
      .text.match(/\b\d{6}\b/)![0];
  };
  return { h, outbox, codeFor };
}

async function passwordAccount(h: Harness, email: string, ip: string) {
  await h.request(
    null,
    "POST",
    "/api/auth/register",
    { email, password: PASSWORD, display_name: "Conta" },
    { "CF-Connecting-IP": ip },
  );
  await h.confirmSignup(email);
  const login = await h.request(
    null,
    "POST",
    "/api/auth/login",
    { email, password: PASSWORD },
    { "CF-Connecting-IP": ip, ...NATIVE },
  );
  expect(login.status).toBe(200);
  return /eut_session=([^;]+)/.exec(login.headers.get("set-cookie")!)![1]!;
}

const post = (h: Harness, path: string, body: unknown, ip: string) =>
  h.request(null, "POST", `/api/auth/reset/code/${path}`, body, { "CF-Connecting-IP": ip });

describe("reset por código", () => {
  it("e-mail sem conta responde igual e não envia nada", async () => {
    const { h, outbox } = await setup();
    try {
      const response = await post(h, "request", { email: "ninguem@exemplo.com" }, "203.0.113.50");
      expect(response.status).toBe(200);
      expect(response.json).toEqual({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(outbox).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });

  it("código certo troca a senha, derruba as outras sessões e abre uma nova; errado e reutilizado não", async () => {
    const { h, codeFor } = await setup();
    try {
      const email = "reset@exemplo.com";
      const ip = "203.0.113.51";
      const oldSession = await passwordAccount(h, email, ip);
      await post(h, "request", { email }, ip);
      const code = await codeFor(email);

      const wrong = await post(h, "keys", { email, code: code === "111111" ? "222222" : "111111" }, ip);
      expect(wrong.status).toBe(422);
      expect(wrong.json.error).toBe("invalid_code");
      const keys = await post(h, "keys", { email, code }, ip);
      expect(keys.status).toBe(200);
      expect(keys.json).toEqual({ mk_wrapped_rc: null });

      const confirmed = await post(h, "confirm", { email, code, password: NEW_PASSWORD }, ip);
      expect(confirmed.status).toBe(200);
      const newSession = /eut_session=([^;]+)/.exec(confirmed.headers.get("set-cookie") ?? "")?.[1];
      expect(newSession, "o aparelho que redefiniu entra na hora").toBeTruthy();
      expect((await h.request(oldSession, "GET", "/api/auth/me")).status).toBe(401);
      expect((await h.request(newSession!, "GET", "/api/auth/me")).status).toBe(200);

      expect((await post(h, "confirm", { email, code, password: NEW_PASSWORD }, ip)).status).toBe(422);
      const login = await h.request(
        null,
        "POST",
        "/api/auth/login",
        { email, password: NEW_PASSWORD },
        { "CF-Connecting-IP": ip, ...NATIVE },
      );
      expect(login.status).toBe(200);
    } finally {
      await h.dispose();
    }
  });

  it("código vencido não vale", async () => {
    const { h, codeFor } = await setup();
    try {
      const email = "vencido@exemplo.com";
      const ip = "203.0.113.52";
      await passwordAccount(h, email, ip);
      await post(h, "request", { email }, ip);
      const code = await codeFor(email);
      await h.db
        .prepare("UPDATE auth_tokens SET expires_at = ?1 WHERE purpose = 'reset_code'")
        .bind(Date.now() - 1)
        .run();
      const late = await post(h, "confirm", { email, code, password: NEW_PASSWORD }, ip);
      expect(late.status).toBe(422);
      expect(late.json.error).toBe("invalid_code");
    } finally {
      await h.dispose();
    }
  });

  it("os palpites são contados por e-mail e queimam o código ao esgotar", async () => {
    const { h, codeFor } = await setup();
    try {
      const email = "palpite@exemplo.com";
      await passwordAccount(h, email, "203.0.113.53");
      await post(h, "request", { email }, "203.0.113.53");
      const code = await codeFor(email);
      const guesses = ["000001", "000002", "000003", "000004", "000005"].filter((guess) => guess !== code);
      for (const [index, guess] of guesses.entries())
        await post(h, "keys", { email, code: guess }, `198.51.100.${index + 1}`);
      const after = await post(h, "confirm", { email, code, password: NEW_PASSWORD }, "198.51.100.99");
      expect(after.status).not.toBe(200);
      expect(after.headers.get("set-cookie")).toBeNull();
    } finally {
      await h.dispose();
    }
  });

  it("conta com chave mestra pede o envelope antes de consumir o código", async () => {
    const { h, codeFor } = await setup();
    try {
      const email = "chave@exemplo.com";
      const ip = "203.0.113.54";
      await passwordAccount(h, email, ip);
      const user = await h.db
        .prepare("SELECT user_id FROM auth_identities WHERE provider_uid = ?1")
        .bind(email)
        .first<{ user_id: string }>();
      await h.db
        .prepare(
          "INSERT INTO user_keys (user_id, mk_wrapped_pw, mk_wrapped_rc) VALUES (?1, 'pw-envelope', 'rc-envelope')",
        )
        .bind(user!.user_id)
        .run();
      await post(h, "request", { email }, ip);
      const code = await codeFor(email);
      expect((await post(h, "keys", { email, code }, ip)).json).toEqual({ mk_wrapped_rc: "rc-envelope" });
      const guarded = await post(h, "confirm", { email, code, password: NEW_PASSWORD }, ip);
      expect(guarded.status).toBe(422);
      expect(guarded.json.error).toBe("keys_rewrap_required");
      const confirmed = await post(
        h,
        "confirm",
        { email, code, password: NEW_PASSWORD, mk_wrapped_pw: "new-pw-envelope" },
        ip,
      );
      expect(confirmed.status, "o código não foi gasto pela recusa").toBe(200);
      const keys = await h.db
        .prepare("SELECT mk_wrapped_pw FROM user_keys WHERE user_id = ?1")
        .bind(user!.user_id)
        .first<{ mk_wrapped_pw: string }>();
      expect(keys?.mk_wrapped_pw).toBe("new-pw-envelope");
    } finally {
      await h.dispose();
    }
  });

  it("conta só Google ganha senha pelo código e passa a entrar com e-mail e senha", async () => {
    const { h, codeFor } = await setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          aud: "google-client-test",
          iss: "https://accounts.google.com",
          sub: "sub-so-google",
          email: "sogoogle@exemplo.com",
          email_verified: "true",
          name: "Só Google",
          exp: String(Math.floor(Date.now() / 1000) + 300),
        }),
      ),
    );
    try {
      const email = "sogoogle@exemplo.com";
      const ip = "203.0.113.55";
      const created = await h.request(
        null,
        "POST",
        "/api/auth/google",
        { credential: "id-token" },
        { "CF-Connecting-IP": ip },
      );
      expect(created.status).toBe(200);
      expect(created.json.user.has_password).toBe(false);
      await post(h, "request", { email }, ip);
      const code = await codeFor(email);
      expect((await post(h, "confirm", { email, code, password: NEW_PASSWORD }, ip)).status).toBe(200);
      const login = await h.request(
        null,
        "POST",
        "/api/auth/login",
        { email, password: NEW_PASSWORD },
        { "CF-Connecting-IP": ip, ...NATIVE },
      );
      expect(login.status).toBe(200);
      expect(login.json.user.id).toBe(created.json.user.id);
      expect(login.json.user.has_password).toBe(true);
    } finally {
      await h.dispose();
    }
  });
});
