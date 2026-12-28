import { afterEach, describe, expect, it, vi } from "vitest";
import { registeredUser, makeHarness } from "./helpers/worker";
import { hashPassword } from "../worker/auth/password";

afterEach(() => vi.unstubAllGlobals());

function googleTokenInfo(sub: string, email: string, name: string) {
  return {
    aud: "google-client-test",
    iss: "https://accounts.google.com",
    sub,
    email,
    email_verified: "true",
    name,
    exp: String(Math.floor(Date.now() / 1000) + 300),
  };
}

describe("Google login", () => {
  it("creates a Google-only account and uses sub as the stable identity", async () => {
    const h = await makeHarness({ GOOGLE_CLIENT_ID: "google-client-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(googleTokenInfo("sub-ana", "Ana@Example.com", "Ana"))),
    );
    try {
      const created = await h.request(null, "POST", "/api/auth/google", {
        credential: "id-token",
        locale: "pt",
        time_zone: "America/Sao_Paulo",
      });
      expect(created.status).toBe(200);
      expect(created.json.user.email).toBe("ana@example.com");
      expect(created.json.user.email_verified).toBe(true);

      const identity = await h.db
        .prepare("SELECT provider_uid, email FROM auth_identities WHERE user_id = ?1 AND provider = 'google'")
        .bind(created.json.user.id)
        .first<{ provider_uid: string; email: string }>();
      expect(identity).toEqual({ provider_uid: "sub-ana", email: "ana@example.com" });
    } finally {
      await h.dispose();
    }
  });

  it("only links an existing password account after password confirmation", async () => {
    const h = await makeHarness({ GOOGLE_CLIENT_ID: "google-client-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(googleTokenInfo("sub-bia", "bia@example.com", "Bia"))),
    );
    try {
      const registered = await h.request(null, "POST", "/api/auth/register", {
        email: "bia@example.com",
        password: "corrente-azul-9",
        display_name: "Bia",
      });
      expect(registered.status).toBe(201);

      const guarded = await h.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      expect(guarded.status).toBe(409);
      expect(guarded.json.error).toBe("google_link_password_required");

      const linked = await h.request(null, "POST", "/api/auth/google", {
        credential: "id-token",
        password: "corrente-azul-9",
      });
      expect(linked.status).toBe(200);
      expect(linked.json.user.id).toBe((await registeredUser(h, "bia@example.com")).id);

      const again = await h.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      expect(again.status).toBe(200);
      expect(again.json.user.id).toBe((await registeredUser(h, "bia@example.com")).id);
    } finally {
      await h.dispose();
    }
  });
});

describe("Google audiences (web, Android and iOS)", () => {
  it("accepts the web client and the extra clients, and refuses any other audience", async () => {
    const h = await makeHarness({
      GOOGLE_CLIENT_ID: "google-client-test",
      GOOGLE_CLIENT_IDS: "ios-client-test, android-extra-test",
    });
    let aud = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...googleTokenInfo(`sub-${aud}`, `${aud}@example.com`, "Aud"), aud })),
    );
    try {
      for (aud of ["google-client-test", "ios-client-test", "android-extra-test"]) {
        const accepted = await h.request(
          null,
          "POST",
          "/api/auth/google",
          { credential: "id-token" },
          { "CF-Connecting-IP": "203.0.113.70" },
        );
        expect(accepted.status, aud).toBe(200);
      }
      aud = "someone-elses-client";
      const refused = await h.request(
        null,
        "POST",
        "/api/auth/google",
        { credential: "id-token" },
        { "CF-Connecting-IP": "203.0.113.70" },
      );
      expect(refused.status).toBe(401);
      expect(refused.json.error).toBe("invalid_google_credential");
    } finally {
      await h.dispose();
    }
  });
});

describe("adaptive login captcha", () => {
  it("asks for Turnstile after repeated failures and clears risk after success", async () => {
    const h = await makeHarness({ TURNSTILE_SECRET_KEY: "turnstile-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ success: true, action: "login", hostname: "test" })),
    );
    try {
      const userId = crypto.randomUUID();
      await h.db.batch([
        // email ALREADY VERIFIED: this test is about the adaptive captcha, and login requires a confirmed address
        // (auth.ts: "senha correta comprova posse da senha, não do endereço"). Without this the final login returns
        // 403 `email_verification_required`, which is correct but another subject, and would hide precisely what
        // this test wants to prove.
        h.db
          .prepare("INSERT INTO users (id, display_name, email_verified_at) VALUES (?1, 'Lia', datetime('now'))")
          .bind(userId),
        h.db
          .prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret, email)
           VALUES (?1, ?2, 'password', 'lia@example.com', ?3, 'lia@example.com')`,
          )
          .bind(crypto.randomUUID(), userId, await hashPassword("corrente-azul-9")),
      ]);

      const first = await h.request(null, "POST", "/api/auth/login", {
        email: "lia@example.com",
        password: "senha-errada-1",
      });
      expect(first.status).toBe(401);

      const second = await h.request(null, "POST", "/api/auth/login", {
        email: "lia@example.com",
        password: "senha-errada-2",
      });
      expect(second.status).toBe(403);
      expect(second.json.error).toBe("captcha_required");

      const guarded = await h.request(null, "POST", "/api/auth/login", {
        email: "lia@example.com",
        password: "corrente-azul-9",
      });
      expect(guarded.status).toBe(403);

      const success = await h.request(null, "POST", "/api/auth/login", {
        email: "lia@example.com",
        password: "corrente-azul-9",
        turnstile_token: "human-token",
      });
      expect(success.status).toBe(200);

      // The email risk resets: the next wrong password is again just "wrong password". The IP counter stays on
      // purpose (signing into your own account does not erase guesses against others).
      const afterSuccess = await h.request(null, "POST", "/api/auth/login", {
        email: "lia@example.com",
        password: "senha-errada-3",
      });
      expect(afterSuccess.status).toBe(401);
    } finally {
      await h.dispose();
    }
  });
});
