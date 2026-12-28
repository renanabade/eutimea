// tests/emailVerified.test.ts: CONTRACT of the functions that open only with a confirmed email.
//
// The reason to exist: the gate lives on the SERVER. Hiding the button is a courtesy to users, not security:
// whoever wants to abuse calls the route directly, and that is exactly who the gate exists to stop. These routes
// are expensive or talk to the outside world on behalf of the account: fetching a URL chosen by the requester
// (`/agenda/ics/fetch`), talking to Google, spending Assistant inference and opening a real Stripe charge with the
// account's email.
//
// The other side of the contract: signing in with Google IS the confirmation. Asking again would request proof of
// what was already proven, and would lock forever whoever only uses Google, since that person never receives the
// confirmation email.

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

/** The routes behind the gate, with any body: the middleware runs BEFORE validation. */
const PROTEGIDAS: [string, string, unknown?][] = [
  ["POST", "/api/agenda/ics/preview", { source_id: "x", content: "y" }],
  ["POST", "/api/agenda/ics/fetch", { source_id: "x", url: "https://exemplo.com/a.ics" }],
  ["POST", "/api/agenda/ics/import", { source_id: "x", content: "y", event_uids: [] }],
  ["POST", "/api/google-calendar/connect", { source_id: "x" }],
  ["POST", "/api/google-calendar/sync", {}],
  // Subscribing creates a real CUSTOMER and CHARGE in Stripe with the account's email: without confirmation, the
  // receipt and renewal notice go from here to someone else's inbox.
  ["POST", "/api/billing/checkout", { cycle: "monthly" }],
  ["POST", "/api/billing/portal", {}],
  // Each Assistant message spends real inference, and the five card-free uses are exactly what a disposable account
  // harvests for free.
  ["POST", "/api/assistant/chat", { message: "oi", request_id: "00000000-0000-4000-8000-000000000001" }],
  ["POST", "/api/assistant/chat/stream", { message: "oi", request_id: "00000000-0000-4000-8000-000000000002" }],
];

/**
 * What stays OUTSIDE the gate even within the same families: these routes are how the screen finds out what is
 * missing and offers confirmation. Closing them would trade an explanation for a mute wall.
 */
const ABERTAS: [string, string][] = [
  ["GET", "/api/billing/status"],
  ["GET", "/api/assistant/status"],
  ["GET", "/api/assistant/preferences"],
];

describe("CONTRACT · an expensive function asks for a confirmed email", () => {
  it("an unconfirmed account gets 403 email_not_verified on protected routes", async () => {
    const me = await h.createUser("Sem confirmar", { emailVerified: false });
    for (const [metodo, rota, corpo] of PROTEGIDAS) {
      const r = await h.request(me.token, metodo, rota, corpo);
      expect(r.status, `${metodo} ${rota}`).toBe(403);
      expect(r.json.error, `${metodo} ${rota}`).toBe("email_not_verified");
    }
  });

  it("after confirming, the same routes stop answering 403", async () => {
    const me = await h.createUser("Confirmado");
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(crypto.randomUUID(), me.id)
      .run();
    await h.db.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?1").bind(me.id).run();
    for (const [metodo, rota, corpo] of PROTEGIDAS) {
      const r = await h.request(me.token, metodo, rota, corpo);
      // what comes after the gate is each route's problem (source 404, validation 400…); the contract here is only:
      // it is NO LONGER the gate that blocks.
      expect(r.status, `${metodo} ${rota}`).not.toBe(403);
    }
  });

  it("what the screen uses to EXPLAIN the gate stays open", async () => {
    const me = await h.createUser("Sem confirmar, mas quer entender", { emailVerified: false });
    for (const [metodo, rota] of ABERTAS) {
      const r = await h.request(me.token, metodo, rota);
      expect(r.status, `${metodo} ${rota}`).toBe(200);
    }
    // and the Assistant status says, in the same query, what the screen needs to build the way out
    expect((await h.request(me.token, "GET", "/api/assistant/status")).json.email_verified).toBe(false);
  });

  it("ordinary app use is NOT blocked by an unconfirmed email", async () => {
    // The gate protects what costs money; creating and checking things is the app working. If someone ever hangs
    // requireVerifiedEmail on /sources or /completion, this test fails.
    const me = await h.createUser("Sem confirmar também", { emailVerified: false });
    const src = await h.request(me.token, "POST", "/api/sources", { type: "list", title: "Minha lista" });
    expect(src.status).toBe(201);
    const sid = src.json.source.id as string;
    expect(
      (await h.request(me.token, "POST", `/api/sources/${sid}/items`, { title: "item", kind: "task" })).status,
    ).toBe(201);
    expect((await h.request(me.token, "GET", "/api/sources")).status).toBe(200);
    expect((await h.request(me.token, "GET", "/api/completion?scope_prefix=")).status).toBe(200);
    // creating an event by hand stays free: only importing/exporting calendars asks for confirmation
    const cal = await h.request(me.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    const ev = await h.request(me.token, "POST", "/api/agenda/events", {
      source_id: cal.json.source.id,
      title: "Café",
      date: "2026-08-20",
      all_day: true,
    });
    expect(ev.status).toBe(201);
  });

  it("TAKING one's own data out never asks for proof, neither the JSON nor the .ics", async () => {
    // The Policy promises, in these words, to export "at any time" (privacy.rights.text): gating would turn a right
    // (LGPD art. 18 / GDPR art. 20) into a reward, and trap exactly those who want to leave. There is no vector:
    // for the dump to be expensive, someone must have put the data there first; a disposable account has nothing to
    // export. Against repetition there is a request ceiling, which is another matter. If someone hangs the gate
    // here, this test fails.
    const me = await h.createUser("Quer os dados de volta", { emailVerified: false });
    expect((await h.request(me.token, "GET", "/api/auth/export")).status).toBe(200);

    // the .ics is the SAME data the JSON already delivers; it stayed outside the gate with it (it used to be a
    // wildcard)
    const cal = await h.request(me.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    const ics = await h.request(me.token, "POST", "/api/agenda/ics/export", { source_id: cal.json.source.id });
    expect(ics.status).not.toBe(403);
  });
});

describe("CONTRACT · password signup opens only after the code", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("creates the pending account, delivers no cookie and opens a session only when the sent code is consumed", async () => {
    let sent = "";
    const signup = await makeHarness({
      EMAIL: {
        send: async (message: { text: string }) => {
          sent = message.text;
          return { messageId: "email-test" };
        },
      },
    });
    try {
      const registered = await signup.request(null, "POST", "/api/auth/register", {
        email: "codigo@exemplo.com",
        password: "corrente-azul-9",
        display_name: "Código",
        locale: "pt",
      });

      expect(registered.status).toBe(201);
      expect(registered.headers.get("set-cookie"), "cadastro pendente não pode criar sessão").toBeNull();
      expect(registered.json).toMatchObject({ verification_required: true });
      const loginBeforeCode = await signup.request(null, "POST", "/api/auth/login", {
        email: "codigo@exemplo.com",
        password: "corrente-azul-9",
      });
      expect(loginBeforeCode.status, "a senha certa não pode contornar o código").toBe(403);
      expect(loginBeforeCode.headers.get("set-cookie")).toBeNull();
      expect(loginBeforeCode.json).toEqual({ error: "email_verification_required" });
      const code = sent.match(/\b\d{6}\b/)?.[0];
      expect(code, "o e-mail precisa carregar um código de seis dígitos").toBeDefined();

      const wrong = await signup.request(null, "POST", "/api/auth/verify/signup/confirm", {
        email: "codigo@exemplo.com",
        code: "000000",
      });
      expect(wrong.status).toBe(422);

      const confirmed = await signup.request(null, "POST", "/api/auth/verify/signup/confirm", {
        email: "codigo@exemplo.com",
        code,
      });
      expect(confirmed.status).toBe(200);
      expect(confirmed.headers.get("set-cookie"), "a sessão só nasce depois da confirmação").toContain("eut_session=");
      expect(confirmed.json.user.email_verified).toBe(true);
    } finally {
      await signup.dispose();
    }
  });

  it("each code accepts few guesses per email, even in parallel and from different IPs", async () => {
    let sent = "";
    const signup = await makeHarness({
      EMAIL: {
        send: async (message: { text: string }) => {
          sent = message.text;
          return { messageId: "email-test" };
        },
      },
    });
    try {
      await signup.request(null, "POST", "/api/auth/register", {
        email: "palpite@exemplo.com",
        password: "corrente-azul-9",
        display_name: "Palpite",
        locale: "pt",
      });
      const code = sent.match(/\b\d{6}\b/)![0];
      const wrongCodes = ["000001", "000002", "000003", "000004", "000005"].filter((guess) => guess !== code);
      const guess = (value: string, ip: string) =>
        signup.request(
          null,
          "POST",
          "/api/auth/verify/signup/confirm",
          { email: "palpite@exemplo.com", code: value },
          { "CF-Connecting-IP": ip },
        );
      await Promise.all(wrongCodes.map((value, index) => guess(value, `203.0.113.${index + 1}`)));
      const afterGuesses = await guess(code, "198.51.100.7");
      expect(afterGuesses.status, "trocar de IP não pode reabrir os palpites").not.toBe(200);
      expect(afterGuesses.headers.get("set-cookie")).toBeNull();
    } finally {
      await signup.dispose();
    }
  });
});

// The other side: signing in with Google IS the confirmation.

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

describe("CONTRACT · signing in with Google already counts as a confirmed email", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a new Google account is born confirmed and uses the functions right away", async () => {
    const hg = await makeHarness({ GOOGLE_CLIENT_ID: "google-client-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(googleTokenInfo("sub-nova", "nova@example.com", "Nova"))),
    );
    try {
      const criada = await hg.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      expect(criada.status).toBe(200);
      expect(criada.json.user.email_verified).toBe(true);
    } finally {
      await hg.dispose();
    }
  });

  it("whoever already had a Google account WITHOUT the mark is fixed by signing in again", async () => {
    // Regression for real people: accounts created before Google recorded the confirmation would be locked FOREVER;
    // whoever signs in only with Google never receives the confirmation email, so there would be no way to unlock
    // by any path on screen.
    const hg = await makeHarness({ GOOGLE_CLIENT_ID: "google-client-test" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(googleTokenInfo("sub-velha", "velha@example.com", "Velha"))),
    );
    try {
      const primeira = await hg.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      const userId = primeira.json.user.id as string;
      // simulates the old account: erases the mark signup wrote
      await hg.db.prepare("UPDATE users SET email_verified_at = NULL WHERE id = ?1").bind(userId).run();

      const denovo = await hg.request(null, "POST", "/api/auth/google", { credential: "id-token" });
      expect(denovo.status).toBe(200);
      expect(denovo.json.user.email_verified).toBe(true);
    } finally {
      await hg.dispose();
    }
  });
});

// The cron is the only place in the product that writes OUTWARD on its own initiative.

describe("CONTRACT · the reminder only goes to an inbox whose owner proved ownership", () => {
  it("sends to the confirmed account and does NOT send to the unconfirmed one", async () => {
    // The two accounts are built EQUAL, and the run is the same: the only difference is the confirmation. The
    // positive assertion is what gives value to the negative one: without it, any setup error (time zone, time,
    // date) would make the test "pass" without ever sending any email. That is what happened in the 1st version: it
    // passed even with the hole reopened.
    const { runReminders } = await import("../worker/reminders");
    // the 1-day reminder fires on the EVE: event tomorrow, run TODAY at 8h local
    const hoje = new Date().toISOString().slice(0, 10);
    const amanha = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    const monta = async (nome: string, email: string, confirmada: boolean) => {
      const u = await h.createUser(nome, { emailVerified: confirmada });
      await h.db
        .prepare(
          "INSERT INTO auth_identities (id, user_id, provider, provider_uid, secret) VALUES (?1, ?2, 'password', ?3, 'x')",
        )
        .bind(crypto.randomUUID(), u.id, email)
        .run();
      await h.db
        .prepare(
          `UPDATE users SET time_zone = 'UTC', email_verified_at = ${confirmada ? "datetime('now')" : "NULL"} WHERE id = ?1`,
        )
        .bind(u.id)
        .run();
      const cal = await h.request(u.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
      const ev = await h.request(u.token, "POST", "/api/agenda/events", {
        source_id: cal.json.source.id,
        title: "Consulta",
        date: amanha,
        all_day: true,
        remind_days: 1,
      });
      expect(ev.status, `evento de ${nome}`).toBe(201);
      return u;
    };

    await monta("Confirmada", "confirmada@exemplo.com", true);
    await monta("Não confirmada", "vitima@exemplo.com", false);

    const enviados: string[] = [];
    const env = {
      DB: h.db,
      EMAIL: {
        send: async (message: { to: string; text: string }) => {
          enviados.push(JSON.stringify(message));
          return { messageId: "email-test" };
        },
      },
      APP_ORIGIN: "https://exemplo.com",
    } as unknown as Parameters<typeof runReminders>[0];
    // 8h LOCAL (CONTRACTS §7); both accounts are in UTC.
    await runReminders(env, new Date(`${hoje}T08:00:00Z`));

    const tudo = enviados.join(" ");
    expect(tudo, "a confirmada TEM que receber — senão o teste não prova nada").toContain("confirmada@exemplo.com");
    expect(tudo, "a não confirmada não pode receber").not.toContain("vitima@exemplo.com");
  });
});
