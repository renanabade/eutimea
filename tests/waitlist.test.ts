// tests/waitlist.test.ts: the waitlist for the mobile app (/app · POST /api/waitlist).
//
// What this file locks in:
//   1. It is PUBLIC. Whoever wants to hear about the app has no account yet: if someone ever hangs requireAuth
//      there, the page becomes a form that only works for people already inside.
//   2. One person, one row. Sending again (changed phones, remembered WhatsApp) UPDATES; without this the list
//      becomes a pile of duplicates and nobody can use it.
//   3. A channel without a contact is not a channel: choosing WhatsApp and leaving the field empty falls back to
//      'email'.
//   4. Reading is for the MOD only: email and phone of people who do not even have an account are the most
//      sensitive data the table holds.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

/**
 * Each test speaks from its own IP. `rateLimit` keeps the window in a MODULE-level Map (it does not die between
 * tests in the same file), so without this the last submissions would turn into 429, which says nothing about the
 * route, only about the order the tests ran.
 */
let ipSeq = 0;
function fromNewIp(): Record<string, string> {
  ipSeq += 1;
  return { "CF-Connecting-IP": `203.0.113.${ipSeq}` };
}

describe("app waitlist (/api/waitlist)", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    await h.dispose();
  });

  it("accepts with no session at all: it is the person who does NOT have an account yet", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "Alguem@Exemplo.com ",
        platform: "android",
        contact_channel: "whatsapp",
        contact: "(71) 90000-0000",
        locale: "pt",
      },
      fromNewIp(),
    );
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });

    const row = await h.db
      .prepare("SELECT email, contact, contact_channel, platform, locale FROM app_waitlist")
      .first<{ email: string; contact: string; contact_channel: string; platform: string; locale: string }>();
    // normalized email (no whitespace, lowercase): it is what guarantees one row per person
    expect(row).toMatchObject({
      email: "alguem@exemplo.com",
      contact: "(71) 90000-0000",
      contact_channel: "whatsapp",
      platform: "android",
      locale: "pt",
    });
  });

  it("sending again updates the SAME row, never duplicates", async () => {
    const first = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "pessoa@exemplo.com",
        platform: "android",
        contact_channel: "email",
      },
      fromNewIp(),
    );
    expect(first.status).toBe(200);

    const again = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "PESSOA@exemplo.com",
        platform: "ios",
        contact_channel: "instagram",
        contact: "@perfil",
      },
      fromNewIp(),
    );
    expect(again.status).toBe(200);

    const rows = await h.db.prepare("SELECT platform, contact, contact_channel FROM app_waitlist").all<{
      platform: string;
      contact: string | null;
      contact_channel: string;
    }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ platform: "ios", contact: "@perfil", contact_channel: "instagram" });
  });

  it("a channel chosen without any contact falls back to email", async () => {
    await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "vazio@exemplo.com",
        platform: "both",
        contact_channel: "whatsapp",
        contact: "   ",
      },
      fromNewIp(),
    );
    const row = await h.db
      .prepare("SELECT contact, contact_channel FROM app_waitlist WHERE email = 'vazio@exemplo.com'")
      .first<{ contact: string | null; contact_channel: string }>();
    expect(row).toMatchObject({ contact: null, contact_channel: "email" });
  });

  it("rejects an invalid email and a nonexistent system", async () => {
    const badEmail = await h.request(null, "POST", "/api/waitlist", { email: "isto-nao-e-email" }, fromNewIp());
    expect(badEmail.status).toBe(400);
    const badPlatform = await h.request(
      null,
      "POST",
      "/api/waitlist",
      { email: "ok@exemplo.com", platform: "windows-phone" },
      fromNewIp(),
    );
    expect(badPlatform.status).toBe(400);
  });

  // --- "which phone do you use?" left the FRONT DOOR and became a CONFIRMATION question (migration 0044) ---

  it("joins the list WITHOUT naming the system: the front door does not demand that decision", async () => {
    const res = await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "sem.sistema@exemplo.com",
        contact_channel: "email",
      },
      fromNewIp(),
    );
    expect(res.status).toBe(200);
    const row = await h.db
      .prepare("SELECT platform FROM app_waitlist WHERE email = 'sem.sistema@exemplo.com'")
      .first<{ platform: string | null }>();
    // NULL is the truth ("did not say"), never an invented value
    expect(row?.platform).toBeNull();
  });

  it("the confirmation fills in the system later, without captcha and without creating a new row", async () => {
    await h.request(null, "POST", "/api/waitlist", { email: "depois@exemplo.com" }, fromNewIp());

    const ok = await h.request(
      null,
      "POST",
      "/api/waitlist/platform",
      {
        email: "DEPOIS@exemplo.com",
        platform: "ios",
      },
      fromNewIp(),
    );
    expect(ok.status).toBe(200);
    const row = await h.db
      .prepare("SELECT platform FROM app_waitlist WHERE email = 'depois@exemplo.com'")
      .first<{ platform: string }>();
    expect(row?.platform).toBe("ios");

    // an email that is not on the list does NOT become a row: otherwise this would be a back door to get on the
    // list without passing Turnstile
    const fantasma = await h.request(
      null,
      "POST",
      "/api/waitlist/platform",
      {
        email: "nunca.entrou@exemplo.com",
        platform: "android",
      },
      fromNewIp(),
    );
    expect(fantasma.status).toBe(200); // uniform response: does not reveal who is on the list
    const total = await h.db.prepare("SELECT COUNT(*) AS n FROM app_waitlist").first<{ n: number }>();
    expect(total?.n).toBe(1);
  });

  it("sending the form again does not erase the system the confirmation already saved", async () => {
    await h.request(null, "POST", "/api/waitlist", { email: "mantem@exemplo.com" }, fromNewIp());
    await h.request(
      null,
      "POST",
      "/api/waitlist/platform",
      { email: "mantem@exemplo.com", platform: "both" },
      fromNewIp(),
    );
    await h.request(
      null,
      "POST",
      "/api/waitlist",
      {
        email: "mantem@exemplo.com",
        contact_channel: "telegram",
        contact: "@perfil",
      },
      fromNewIp(),
    );

    const row = await h.db
      .prepare("SELECT platform, contact FROM app_waitlist WHERE email = 'mantem@exemplo.com'")
      .first<{ platform: string; contact: string }>();
    expect(row).toMatchObject({ platform: "both", contact: "@perfil" });
  });

  it("the list opens only to the mod: a regular account gets the same closed door as the rest of the panel", async () => {
    await h.request(null, "POST", "/api/waitlist", { email: "alguem@exemplo.com", platform: "ios" }, fromNewIp());

    const comum = await h.createUser("Pessoa");
    const negado = await h.request(comum.token, "GET", "/api/mod/waitlist");
    expect(negado.status).toBe(404);

    const mod = await h.createUser("Dona");
    await h.db.batch([
      h.db.prepare("UPDATE users SET role = 'mod' WHERE id = ?1").bind(mod.id),
      h.db
        .prepare(
          "INSERT INTO auth_identities (id,user_id,provider,provider_uid,email) VALUES ('waitlist-mod-identity',?1,'password','dono@interno.test','dono@interno.test')",
        )
        .bind(mod.id),
    ]);
    const ok = await h.request(mod.token, "GET", "/api/mod/waitlist");
    expect(ok.status).toBe(200);
    expect(ok.json.waitlist).toHaveLength(1);
    expect(ok.json.waitlist[0]).toMatchObject({ email: "alguem@exemplo.com", platform: "ios" });
  });

  it("with TURNSTILE_SECRET_KEY in the environment, a submission without a captcha token does not get in", async () => {
    const res = await h.requestWithEnv(
      { TURNSTILE_SECRET_KEY: "segredo-de-teste" },
      null,
      "POST",
      "/api/waitlist",
      { email: "robo@exemplo.com", platform: "android" },
      fromNewIp(),
    );
    expect(res.status).toBe(422);
    expect(res.json.error).toBe("captcha_failed");
    const count = await h.db.prepare("SELECT COUNT(*) AS n FROM app_waitlist").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });
});
