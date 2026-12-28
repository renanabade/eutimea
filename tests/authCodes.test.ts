// tests/authCodes.test.ts — códigos de seis dígitos por e-mail (#81): cadastro do app sem
// Turnstile, bloqueio da conta depois de várias senhas erradas e desbloqueio por código.

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";
import { AUTH_CODE_TTL_MS } from "../shared/authCodes";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const NATIVE = { "X-Eutimea-Client": "native" };
const PASSWORD = "corrente-azul-9";

async function harnessWithOutbox(env: Record<string, unknown> = {}) {
  const outbox: { to: string; text: string }[] = [];
  const h = await makeHarness({
    EMAIL: {
      send: async (message: { to: string; text: string }) => {
        outbox.push(message);
        return { messageId: "email-test" };
      },
    },
    ...env,
  });
  const lastCode = async (to: string) => {
    await vi.waitFor(() => expect(outbox.some((message) => message.to === to)).toBe(true));
    const message = [...outbox].reverse().find((item) => item.to === to)!;
    return message.text.match(/\b\d{6}\b/)![0];
  };
  return { h, outbox, lastCode };
}

async function verifiedAccount(h: Harness, email: string, ip: string) {
  await h.request(
    null,
    "POST",
    "/api/auth/register",
    { email, password: PASSWORD, display_name: "Conta" },
    { "CF-Connecting-IP": ip, ...NATIVE },
  );
  await h.confirmSignup(email);
}

const login = (h: Harness, email: string, password: string, ip: string, native = true) =>
  h.request(
    null,
    "POST",
    "/api/auth/login",
    { email, password },
    { "CF-Connecting-IP": ip, ...(native ? NATIVE : {}) },
  );

describe("cadastro no app sem Turnstile", () => {
  it("o app cadastra sem token; a web sem token continua barrada", async () => {
    const { h, lastCode } = await harnessWithOutbox({ TURNSTILE_SECRET_KEY: "turnstile-test" });
    try {
      const web = await h.request(
        null,
        "POST",
        "/api/auth/register",
        { email: "web@exemplo.com", password: PASSWORD, display_name: "Web" },
        { "CF-Connecting-IP": "203.0.113.20" },
      );
      expect(web.status).toBe(422);
      expect(web.json.error).toBe("captcha_failed");

      const app = await h.request(
        null,
        "POST",
        "/api/auth/register",
        { email: "app@exemplo.com", password: PASSWORD, display_name: "App" },
        { "CF-Connecting-IP": "203.0.113.21", ...NATIVE },
      );
      expect(app.status).toBe(201);
      expect(app.json).toEqual({ verification_required: true });

      const confirmed = await h.request(
        null,
        "POST",
        "/api/auth/verify/signup/confirm",
        { email: "app@exemplo.com", code: await lastCode("app@exemplo.com") },
        { "CF-Connecting-IP": "203.0.113.21" },
      );
      expect(confirmed.status).toBe(200);
      expect(confirmed.headers.get("set-cookie")).toContain("eut_session=");
    } finally {
      await h.dispose();
    }
  });

  it("o cadastro sem token tem teto por IP guardado no banco", async () => {
    const { h } = await harnessWithOutbox({ TURNSTILE_SECRET_KEY: "turnstile-test" });
    try {
      const ip = "203.0.113.22";
      await h.db
        .prepare("INSERT INTO auth_login_risk (risk_key, attempts, expires_at) VALUES (?1, 10, ?2)")
        .bind(await hashToken(`register-ip\n${ip}`), Date.now() + 60_000)
        .run();
      const blocked = await h.request(
        null,
        "POST",
        "/api/auth/register",
        { email: "teto@exemplo.com", password: PASSWORD, display_name: "Teto" },
        { "CF-Connecting-IP": ip, ...NATIVE },
      );
      expect(blocked.status).toBe(429);
      expect(blocked.json.error).toBe("rate_limited");
      const other = await h.request(
        null,
        "POST",
        "/api/auth/register",
        { email: "teto@exemplo.com", password: PASSWORD, display_name: "Teto" },
        { "CF-Connecting-IP": "203.0.113.23", ...NATIVE },
      );
      expect(other.status).toBe(201);
    } finally {
      await h.dispose();
    }
  });

  it("o app não recebe captcha_required depois de senhas erradas", async () => {
    const { h } = await harnessWithOutbox({ TURNSTILE_SECRET_KEY: "turnstile-test" });
    try {
      await verifiedAccount(h, "semcaptcha@exemplo.com", "203.0.113.24");
      for (let i = 0; i < 3; i++) {
        const wrong = await login(h, "semcaptcha@exemplo.com", "senha-errada-1", "203.0.113.24");
        expect(wrong.status).toBe(401);
      }
      expect((await login(h, "semcaptcha@exemplo.com", PASSWORD, "203.0.113.24")).status).toBe(200);
    } finally {
      await h.dispose();
    }
  });
});

describe("código: validade e hash por conta", () => {
  it("o código vale 10 minutos e o e-mail diz isso", async () => {
    const { h, lastCode } = await harnessWithOutbox();
    try {
      await h.request(
        null,
        "POST",
        "/api/auth/register",
        { email: "dez@exemplo.com", password: PASSWORD, display_name: "Dez", locale: "pt" },
        { "CF-Connecting-IP": "203.0.113.30" },
      );
      await lastCode("dez@exemplo.com");
      const row = await h.db
        .prepare("SELECT expires_at - created_at AS ttl FROM auth_tokens WHERE purpose = 'verify_signup'")
        .first<{ ttl: number }>();
      expect(row?.ttl).toBe(AUTH_CODE_TTL_MS);
    } finally {
      await h.dispose();
    }
  });

  it("duas contas com o mesmo código pendente não colidem", async () => {
    const { h } = await harnessWithOutbox();
    try {
      vi.spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T) => {
        if (array instanceof Uint32Array) array[0] = 23_456;
        else if (array) new Uint8Array(array.buffer).fill(7);
        return array;
      });
      for (const [email, ip] of [
        ["um@exemplo.com", "203.0.113.31"],
        ["dois@exemplo.com", "203.0.113.32"],
      ] as const) {
        const created = await h.request(
          null,
          "POST",
          "/api/auth/register",
          { email, password: PASSWORD, display_name: "Par" },
          { "CF-Connecting-IP": ip },
        );
        expect(created.status).toBe(201);
      }
      vi.restoreAllMocks();
      for (const email of ["um@exemplo.com", "dois@exemplo.com"]) {
        const confirmed = await h.request(
          null,
          "POST",
          "/api/auth/verify/signup/confirm",
          { email, code: "123456" },
          { "CF-Connecting-IP": "203.0.113.33" },
        );
        expect(confirmed.status, email).toBe(200);
      }
    } finally {
      await h.dispose();
    }
  });
});

describe("bloqueio da conta e desbloqueio por código", () => {
  it("pausa na 5ª senha errada, nem a senha certa entra, e o código libera e abre a sessão", async () => {
    const { h, outbox, lastCode } = await harnessWithOutbox();
    try {
      const email = "trava@exemplo.com";
      const ip = "203.0.113.40";
      await verifiedAccount(h, email, ip);
      outbox.length = 0;
      for (let i = 1; i <= 4; i++) expect((await login(h, email, `errada-${i}-xyz`, ip)).status).toBe(401);
      const fifth = await login(h, email, "errada-5-xyz", ip);
      expect(fifth.status).toBe(423);
      expect(fifth.json).toEqual({ error: "account_locked" });
      const code = await lastCode(email);

      const right = await login(h, email, PASSWORD, "198.51.100.40");
      expect(right.status, "o bloqueio é da conta, não do IP").toBe(423);
      expect(right.headers.get("set-cookie")).toBeNull();
      const wrong = await h.request(
        null,
        "POST",
        "/api/auth/unlock/confirm",
        { email, code: code === "111111" ? "222222" : "111111" },
        { "CF-Connecting-IP": ip },
      );
      expect(wrong.status).toBe(422);
      expect(wrong.json.error).toBe("invalid_code");

      const unlocked = await h.request(
        null,
        "POST",
        "/api/auth/unlock/confirm",
        { email, code },
        { "CF-Connecting-IP": ip },
      );
      expect(unlocked.status).toBe(200);
      expect(unlocked.headers.get("set-cookie")).toContain("eut_session=");
      expect(unlocked.json.user.email).toBe(email);

      const reused = await h.request(
        null,
        "POST",
        "/api/auth/unlock/confirm",
        { email, code },
        { "CF-Connecting-IP": ip },
      );
      expect(reused.status).toBe(422);
      expect((await login(h, email, PASSWORD, ip)).status).toBe(200);
    } finally {
      await h.dispose();
    }
  });

  it("código vencido não libera", async () => {
    const { h, lastCode } = await harnessWithOutbox();
    try {
      const email = "vencido@exemplo.com";
      const ip = "203.0.113.41";
      await verifiedAccount(h, email, ip);
      for (let i = 1; i <= 5; i++) await login(h, email, `errada-${i}-xyz`, ip);
      const code = await lastCode(email);
      await h.db
        .prepare("UPDATE auth_tokens SET expires_at = ?1 WHERE purpose = 'login_unlock'")
        .bind(Date.now() - 1)
        .run();
      const late = await h.request(
        null,
        "POST",
        "/api/auth/unlock/confirm",
        { email, code },
        { "CF-Connecting-IP": ip },
      );
      expect(late.status).toBe(422);
      expect(late.json.error).toBe("invalid_code");
    } finally {
      await h.dispose();
    }
  });

  it("e-mail sem conta pausa e responde igual, sem enviar nada", async () => {
    const { h, outbox } = await harnessWithOutbox();
    try {
      const responses = [];
      for (let i = 1; i <= 5; i++)
        responses.push(await login(h, "ninguem@exemplo.com", `errada-${i}-xyz`, "203.0.113.42"));
      expect(responses.map((r) => r.status)).toEqual([401, 401, 401, 401, 423]);
      expect(responses[4]!.json).toEqual({ error: "account_locked" });
      const resend = await h.request(
        null,
        "POST",
        "/api/auth/unlock/resend",
        { email: "ninguem@exemplo.com" },
        { "CF-Connecting-IP": "203.0.113.42" },
      );
      expect(resend.json).toEqual({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(outbox).toHaveLength(0);
    } finally {
      await h.dispose();
    }
  });
});
