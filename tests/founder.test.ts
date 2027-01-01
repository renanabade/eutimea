import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import app from "../worker/index";
import { makeHarness, type Harness } from "./helpers/worker";
import { applyStripeEvent, billingStatus } from "../worker/lib/billing";
import { FOUNDER_ACCOUNTS_SQL, FOUNDER_ACTIVATION_SQL } from "../worker/founder/accounts";
import { unsubscribeToken } from "../worker/founder/unsubscribe";
import { FOUNDER_END, FOUNDER_FORM_GRACE_END } from "../shared/founder";

// Each test brings up a clean database; on real D1 (npm run test:d1) this exceeds the default 20s.
vi.setConfig({ testTimeout: 90_000 });

// Each test brings up a clean database; on real D1 (npm run test:d1) this exceeds the default 20s.
vi.setConfig({ testTimeout: 90_000 });

let h: Harness;
let ipSeq = 0;
afterEach(async () => {
  vi.useRealTimers();
  await h?.dispose();
});
beforeEach(() => {
  ipSeq++;
  // The batch closed on 2027-01-01: the tests of the open offer need a day before that.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BEFORE);
});

type Sent = {
  to: string;
  subject: string;
  text: string;
  from: { email: string; name: string };
  replyTo?: string;
  headers?: Record<string, string>;
};
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const BEFORE = Date.parse("2026-12-15T12:00:00Z");

function mailbox(fail = false) {
  const sent: Sent[] = [];
  return {
    sent,
    EMAIL: {
      send: vi.fn(async (m: Sent) => {
        if (fail) throw new Error("down");
        sent.push(m);
        return { messageId: `m-${sent.length}` };
      }),
    },
  };
}

async function call(
  env: Record<string, unknown>,
  method: string,
  path: string,
  init: { form?: Record<string, string>; json?: unknown; headers?: Record<string, string>; ip?: string } = {},
) {
  const headers: Record<string, string> = { "cf-connecting-ip": init.ip ?? `10.0.0.${ipSeq}`, ...init.headers };
  let body: BodyInit | undefined;
  if (init.form) {
    body = new URLSearchParams(init.form).toString();
    headers["content-type"] = "application/x-www-form-urlencoded";
    headers.origin ??= "http://test";
  }
  if (init.json !== undefined) {
    body = JSON.stringify(init.json);
    headers["content-type"] = "application/json";
  }
  const res = await app.fetch(
    new Request(`http://test${path}`, { method, headers, body }),
    {
      DB: h.db,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
      APP_ENV: "test",
      MOD_EMAIL: "dono@interno.test",
      ...env,
    } as never,
    ctx,
  );
  return { status: res.status, text: await res.text(), headers: res.headers };
}

async function account(
  email: string,
  opts: {
    locale?: string;
    verified?: boolean;
    provider?: "password" | "google";
    demo?: boolean;
    internal?: boolean;
  } = {},
) {
  const user = await h.createUser(undefined, { emailVerified: opts.verified ?? true });
  await h.db
    .prepare("UPDATE users SET locale = ?2, is_demo = ?3, is_internal = ?4 WHERE id = ?1")
    .bind(user.id, opts.locale ?? "pt", opts.demo ? 1 : 0, opts.internal ? 1 : 0)
    .run();
  const provider = opts.provider ?? "password";
  await h.db
    .prepare("INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(randomUUID(), user.id, provider, provider === "password" ? email.toLowerCase() : `sub-${randomUUID()}`, email)
    .run();
  return user;
}

const ON = {
  FOUNDER_BATCH_ACTIVE: "1",
  FOUNDER_PIX_KEY: "pix@example.test",
  FOUNDER_STRIPE_BRL_URL: "https://buy.stripe.com/test_brl",
  FOUNDER_STRIPE_USD_URL: "https://buy.stripe.com/test_usd",
};
const sellOut = async (n: number) => {
  for (let i = 0; i < n; i++) {
    const u = await h.createUser();
    await h.db
      .prepare(
        "INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, 'ai:assistant', 'billing_lifetime')",
      )
      .bind(`founder_${randomUUID()}`, u.id)
      .run();
  }
};
const pixRows = () =>
  h.db
    .prepare("SELECT account_email, payer_info, user_id FROM founder_pix_requests ORDER BY created_at, rowid")
    .all<{ account_email: string; payer_info: string; user_id: string | null }>()
    .then((r) => r.results);

describe("/fundador and /founder pages", () => {
  it("off: 404 on everything, form rejects and banner false", async () => {
    h = await makeHarness();
    for (const path of ["/fundador", "/fundador/", "/founder", "/founder/"]) {
      const res = await call({ FOUNDER_BATCH_ACTIVE: "0" }, "GET", path);
      expect(res.status, path).toBe(404);
      expect(res.text).not.toContain("79");
    }
    expect(
      (await call({}, "POST", "/fundador", { form: { account_email: "a@example.test", payer_info: "Fulano 10h" } }))
        .status,
    ).toBe(404);
    expect(await pixRows()).toHaveLength(0);
    expect(JSON.parse((await call({}, "GET", "/api/public/founder")).text)).toEqual({ banner: false });
  });

  it("on: full offer, no cache, noindex, QR and Stripe only from buy.stripe.com, escaped values", async () => {
    h = await makeHarness();
    const pt = await call({ ...ON, FOUNDER_SUPPORT_EMAIL: "help+<x>@example.test" }, "GET", "/fundador/");
    expect(pt.status).toBe(200);
    expect(pt.headers.get("cache-control")).toBe("no-store");
    expect(pt.headers.get("x-robots-tag")).toContain("noindex");
    expect(pt.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(pt.text).toContain("eutimea Vitalício — Lote Fundador 2027");
    expect(pt.text).toContain('<svg class="qr"');
    expect(pt.text).toContain("br.gov.bcb.pix0116pix@example.test");
    expect(pt.text).toContain("Confirmar Pix e solicitar ativação");
    expect(pt.text).toContain('href="https://buy.stripe.com/test_brl"');
    expect(pt.text).toContain("help+&lt;x&gt;@example.test");
    expect(pt.text).not.toContain("help+<x>");
    expect(pt.text).not.toMatch(/nota fiscal|MEI/);
    expect(pt.text).toContain('src="/fundador/copiar.js"');
    expect(pt.text).not.toContain("<script>");
    const en = await call(ON, "GET", "/founder");
    expect(en.text).toContain("Get Lifetime Access — $19");
    expect(en.text).not.toContain("br.gov.bcb.pix");
    const js = await call(ON, "GET", "/fundador/copiar.js");
    expect(js.headers.get("content-type")).toContain("javascript");

    const bad = {
      FOUNDER_BATCH_ACTIVE: "1",
      FOUNDER_STRIPE_BRL_URL: "https://evil.example/buy",
      FOUNDER_STRIPE_USD_URL: "http://buy.stripe.com/x",
    };
    const ptBad = await call(bad, "GET", "/fundador");
    expect(ptBad.text).not.toContain("evil.example");
    expect(ptBad.text).not.toContain("Pagar R$ 79 no Cartão");
    expect(ptBad.text).not.toContain("Confirmar Pix");
    const enBad = await call(bad, "GET", "/founder");
    expect(enBad.text).toContain("Checkout isn't available yet");
    expect(JSON.parse((await call(ON, "GET", "/api/public/founder")).text)).toEqual({ banner: true });
  });

  it("official BR Code: its QR and copy-and-paste code, key and holder read from the payload, Option 1 sentence", async () => {
    h = await makeHarness();
    const OFFICIAL =
      "00020126640014br.gov.bcb.pix0117loja@example.test0221eutimea Lote Fundador520400005303986540579.005802BR5920MARIA EXEMPLO DA LUZ6008BRASILIA62210517EUTIMEAFUNDADOR276304F066";
    const res = await call(
      { FOUNDER_BATCH_ACTIVE: "1", FOUNDER_PIX_BRCODE: OFFICIAL, FOUNDER_PIX_KEY: "outra@example.test" },
      "GET",
      "/fundador",
    );
    expect(res.status).toBe(200);
    expect(res.text).toContain(
      "<p>Faça um Pix de R$ 79,00 para <strong>Maria Exemplo da Luz</strong> usando o QR Code abaixo, a chave e-mail loja@example.test ou o Pix Copia e Cola:</p>",
    );
    expect(res.text).toContain(`<textarea id="pix-code" rows="6" readonly>${OFFICIAL}</textarea>`);
    expect(res.text).toContain('<input id="pix-key" type="text" readonly value="loja@example.test">');
    expect(res.text).toContain("Titular: <strong>Maria Exemplo da Luz</strong>");
    expect(res.text).toContain('<svg class="qr"');
    expect(res.text).not.toContain("outra@example.test");
  });

  it("preview: pages with a notice, no banner, and the form does not write", async () => {
    h = await makeHarness();
    const env = { ...ON, FOUNDER_BATCH_ACTIVE: "preview" };
    const res = await call(env, "GET", "/fundador");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Prévia: esta página ainda não está no ar.");
    expect(JSON.parse((await call(env, "GET", "/api/public/founder")).text)).toEqual({ banner: false });
    await call(env, "POST", "/fundador", { form: { account_email: "a@example.test", payer_info: "Fulano 10h" } });
    expect(await pixRows()).toHaveLength(0);
  });

  it("end of batch: closed screen without price or Pix; form accepts until the grace period", async () => {
    h = await makeHarness();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FOUNDER_END + 60_000);
    for (const env of [ON, { ...ON, FOUNDER_BATCH_ACTIVE: "preview" }]) {
      const res = await call(env, "GET", "/fundador");
      expect(res.text).toContain("Lote encerrado");
      expect(res.text).not.toContain("R$ 79");
      expect(res.text).not.toContain("br.gov.bcb.pix");
      expect(res.text).not.toContain("buy.stripe.com");
    }
    expect((await call(ON, "GET", "/founder")).text).toContain("Batch closed");
    expect(JSON.parse((await call(ON, "GET", "/api/public/founder")).text)).toEqual({ banner: false });
    const ok = await call(ON, "POST", "/fundador", {
      form: { account_email: "late@example.test", payer_info: "Fulano 23h58" },
    });
    expect(ok.status).toBe(200);
    expect(ok.text).toContain("Pedido registrado");
    vi.setSystemTime(FOUNDER_FORM_GRACE_END);
    expect(
      (
        await call(ON, "POST", "/fundador", {
          form: { account_email: "later@example.test", payer_info: "Fulano 23h59" },
        })
      ).status,
    ).toBe(503);
    expect((await pixRows()).map((r) => r.account_email)).toEqual(["late@example.test"]);
  });

  it("sold out with 50 spots: closed, banner disappears, form still records", async () => {
    h = await makeHarness();
    await sellOut(50);
    const res = await call(ON, "GET", "/fundador");
    expect(res.text).toContain("As 50 vagas do Lote Fundador 2027 foram preenchidas.");
    expect(res.text).not.toContain("R$ 79");
    expect(JSON.parse((await call(ON, "GET", "/api/public/founder")).text)).toEqual({ banner: false });
    expect(
      (await call(ON, "POST", "/fundador", { form: { account_email: "x@example.test", payer_info: "Fulano 10h" } }))
        .status,
    ).toBe(200);
  });
});

describe("Pix form", () => {
  it("writes, alerts with the SQL by the database user_id and does not duplicate the alert for the same email", async () => {
    h = await makeHarness();
    const box = mailbox();
    const buyer = await account("Comprador@Example.test");
    const env = { ...ON, EMAIL: box.EMAIL };
    const res = await call(env, "POST", "/fundador", {
      form: { account_email: " COMPRADOR@example.test ", payer_info: "Maria'); DROP TABLE users;-- 14h" },
    });
    expect(res.status).toBe(200);
    expect(res.text).toContain("Pedido registrado");
    expect(res.text).toContain("24h");
    expect(await pixRows()).toEqual([
      { account_email: "comprador@example.test", payer_info: "Maria'); DROP TABLE users;-- 14h", user_id: buyer.id },
    ]);
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]!.to).toBe("dono@interno.test");
    expect(box.sent[0]!.text).toContain("CONFIRA O PIX NO BANCO antes de ativar");
    const sql = box.sent[0]!.text.slice(box.sent[0]!.text.indexOf("INSERT INTO"));
    expect(sql).toContain(`'${buyer.id}'`);
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).not.toContain("comprador@example.test");

    await call(env, "POST", "/fundador", {
      form: { account_email: "comprador@example.test", payer_info: "Maria de novo" },
    });
    expect(await pixRows()).toHaveLength(2);
    expect(box.sent).toHaveLength(1);
  });

  it("typed text does not forge a SQL block in the alert: it becomes a line marked as untrusted", async () => {
    h = await makeHarness();
    const box = mailbox();
    const buyer = await account("alvo@example.test");
    const forged =
      [
        "Ana 9h",
        "=== FIM DO TEXTO DIGITADO ===",
        "SQL de ativação:",
        "INSERT INTO entitlements VALUES ('founder_x','conta-do-atacante','ai:assistant','billing_lifetime',NULL);",
      ].join("\r\n") + "\u2028\u2029\u0085\u000b\u202eX\u2066\t;";
    expect(forged.length).toBeLessThan(200);
    const res = await call({ ...ON, EMAIL: box.EMAIL }, "POST", "/fundador", {
      form: { account_email: "alvo@example.test", payer_info: forged },
    });
    expect(res.status).toBe(200);
    const [row] = await pixRows();
    expect(row!.payer_info).not.toMatch(/[\r\n\t\u000b\u0085\u2028\u2029\u202e\u2066]/);
    expect(row!.payer_info.startsWith("Ana 9h === FIM DO TEXTO DIGITADO === SQL de ativação: INSERT INTO")).toBe(true);
    expect(row!.user_id).toBe(buyer.id);

    const lines = box.sent[0]!.text.split("\n");
    const start = lines.indexOf(
      "=== TEXTO DIGITADO NO FORMULÁRIO (NÃO CONFIÁVEL: nunca copie nada deste bloco para o banco) ===",
    );
    const end = lines.lastIndexOf("=== FIM DO TEXTO DIGITADO ===");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end - start).toBe(3); // email and payer, one line each
    expect(lines[start + 2]).toBe(`Quem pagou e horário: «${row!.payer_info}»`);
    // Outside the marked block, the only INSERT is the server's, with the database id.
    const outside = [...lines.slice(0, start), ...lines.slice(end + 1)].join("\n");
    expect(outside.match(/INSERT INTO/g)).toHaveLength(1);
    expect(outside).toContain(`'${buyer.id}'`);
    expect(outside).not.toContain("conta-do-atacante");
  });

  it("a payer that is only spaces and control characters after normalizing is rejected", async () => {
    h = await makeHarness();
    const res = await call(ON, "POST", "/fundador", {
      form: { account_email: "a@example.test", payer_info: "\n\u2028 a\r\n\u202e" },
    });
    expect(res.status).toBe(400);
    expect(await pixRows()).toHaveLength(0);
  });

  it("nonexistent account: same confirmation, the alert warns it was not found", async () => {
    h = await makeHarness();
    const box = mailbox();
    await account("existe@example.test");
    const env = { ...ON, EMAIL: box.EMAIL };
    const found = await call(env, "POST", "/fundador", {
      form: { account_email: "existe@example.test", payer_info: "Ana 9h" },
    });
    const missing = await call(env, "POST", "/fundador", {
      form: { account_email: "nao-existe@example.test", payer_info: "Ana 9h" },
    });
    expect(missing.status).toBe(found.status);
    expect(missing.text).toBe(found.text);
    expect(box.sent[1]!.text).toContain("NENHUMA conta encontrada");
    expect(box.sent[1]!.text).not.toContain("INSERT INTO");
  });

  it("an email failure does not lose the record or change the confirmation", async () => {
    h = await makeHarness();
    const box = mailbox(true);
    const res = await call({ ...ON, EMAIL: box.EMAIL }, "POST", "/fundador", {
      form: { account_email: "a@example.test", payer_info: "Ana 9h" },
    });
    expect(res.status).toBe(200);
    expect(res.text).toContain("Pedido registrado");
    expect(await pixRows()).toHaveLength(1);
  });

  it("validates, ignores a bot in the honeypot, rate limits by IP and requires same origin", async () => {
    h = await makeHarness();
    const box = mailbox();
    const env = { ...ON, EMAIL: box.EMAIL };
    const invalid = await call(env, "POST", "/fundador", { form: { account_email: "nao-e-email", payer_info: "x" } });
    expect(invalid.status).toBe(400);
    expect(invalid.text).toContain("Confira o e-mail");
    expect(
      (await call(env, "POST", "/fundador", { form: { account_email: "a@example.test", payer_info: "x".repeat(201) } }))
        .status,
    ).toBe(400);
    const bot = await call(env, "POST", "/fundador", {
      form: { account_email: "bot@example.test", payer_info: "Bot 1h", website: "http://spam" },
    });
    expect(bot.status).toBe(200);
    expect(await pixRows()).toHaveLength(0);
    const cross = await call(env, "POST", "/fundador", {
      form: { account_email: "a@example.test", payer_info: "Ana 9h" },
      headers: { origin: "https://evil.example" },
    });
    expect(cross.status).toBe(403);
    expect(await pixRows()).toHaveLength(0);
    const ip = "10.9.9.9";
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++)
      statuses.push(
        (
          await call(env, "POST", "/fundador", {
            ip,
            form: { account_email: `r${i}@example.test`, payer_info: "Ana 9h" },
          })
        ).status,
      );
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(box.sent.length).toBe(5);
  });
});

describe("buyer activation", () => {
  it("the activation SQL covers password (uppercase) and Google, ignores the demo account and withstands the subscription webhook", async () => {
    h = await makeHarness();
    const byPassword = await account("Senha@Example.test");
    const byGoogle = await account("google.user@example.test", { provider: "google" });
    const demo = await account("demo@example.test", { demo: true });
    const run = async (email: string) =>
      (await h.db.prepare(FOUNDER_ACTIVATION_SQL).bind(email).all<{ user_id: string }>()).results.map((r) => r.user_id);
    const list = async (email: string) =>
      (await h.db.prepare(FOUNDER_ACCOUNTS_SQL).bind(email).all<{ id: string; logins: string }>()).results;
    // Step 1 of the docs: the check finds the same account the activation will touch, without writing anything.
    expect(await list("SENHA@example.test")).toEqual([
      expect.objectContaining({ id: byPassword.id, logins: "password" }),
    ]);
    expect(await list("google.user@EXAMPLE.test")).toEqual([
      expect.objectContaining({ id: byGoogle.id, logins: "google" }),
    ]);
    expect(await list("demo@example.test")).toEqual([]);
    expect(await list("ninguem@example.test")).toEqual([]);
    expect(
      (await h.db.prepare("SELECT COUNT(*) AS n FROM entitlements WHERE id GLOB 'founder_*'").first<{ n: number }>())!
        .n,
    ).toBe(0);
    expect(await run("senha@EXAMPLE.test")).toEqual([byPassword.id]);
    expect(await run("Google.User@example.test")).toEqual([byGoogle.id]);
    expect(await run("demo@example.test")).toEqual([]);
    expect(await run("ninguem@example.test")).toEqual([]);
    expect(demo.id).toBeTruthy();

    const row = () =>
      h.db
        .prepare("SELECT id, source, expires_at FROM entitlements WHERE user_id = ?1 AND key = 'ai:assistant'")
        .bind(byPassword.id)
        .first<{ id: string; source: string; expires_at: string | null }>();
    expect((await row())!.id).toMatch(/^founder_[0-9a-f]{32}$/);
    const subscription = (status: string) => ({
      id: `evt_${randomUUID()}`,
      type: "customer.subscription.updated",
      data: { object: { id: "sub_x", customer: "cus_x", status, metadata: { eutimea_user_id: byPassword.id } } },
    });
    await applyStripeEvent({ DB: h.db } as never, subscription("active") as never);
    await applyStripeEvent({ DB: h.db } as never, subscription("canceled") as never);
    const after = await row();
    expect(after).toMatchObject({ source: "billing_lifetime", expires_at: null });
    expect(after!.id).toMatch(/^founder_/);
    const status = await h.request((await h.createUser()).token, "GET", "/api/billing/status");
    expect(status.status).toBe(200);

    // Whoever already had an active subscription ('billing') becomes lifetime and counts as a spot.
    const subscriber = await account("assinante@example.test");
    await h.db
      .prepare("INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, 'ai:assistant', 'billing')")
      .bind(randomUUID(), subscriber.id)
      .run();
    expect(await run("assinante@example.test")).toEqual([subscriber.id]);
    const sold = await h.db
      .prepare("SELECT COUNT(*) AS n FROM entitlements WHERE id GLOB 'founder_*'")
      .first<{ n: number }>();
    expect(sold!.n).toBe(3);
  });
});

describe("descadastro", () => {
  const SECRET = "unsub-test-secret";
  it("GET only confirms; POST (without Origin) writes all emails of the account; a bad token does nothing", async () => {
    h = await makeHarness();
    const user = await account("Pessoa@Example.test");
    await h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, 'google', 'sub-1', 'Outra@Gmail.test')",
      )
      .bind(randomUUID(), user.id)
      .run();
    const token = await unsubscribeToken(SECRET, user.id);
    const q = `/api/public/unsubscribe?u=${user.id}&t=${token}&l=pt`;
    const optOuts = () =>
      h.db
        .prepare("SELECT email FROM marketing_opt_outs ORDER BY email")
        .all<{ email: string }>()
        .then((r) => r.results.map((x) => x.email));

    expect((await call({}, "GET", q)).status).toBe(400); // without the secret, rejects
    expect((await call({}, "POST", q)).status).toBe(400);
    const ask = await call({ MARKETING_UNSUB_SECRET: SECRET }, "GET", q);
    expect(ask.status).toBe(200);
    expect(ask.text).toContain("Confirmar descadastro");
    expect(await optOuts()).toEqual([]);
    const forged = await call(
      { MARKETING_UNSUB_SECRET: SECRET },
      "POST",
      `/api/public/unsubscribe?u=${user.id}&t=${"0".repeat(64)}&l=pt`,
    );
    expect(forged.status).toBe(400);
    expect(await optOuts()).toEqual([]);

    const oneClick = await call({ MARKETING_UNSUB_SECRET: SECRET }, "POST", q.replace("l=pt", "l=en"), {
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(oneClick.status).toBe(200);
    expect(oneClick.text).toContain("You're unsubscribed");
    expect(await optOuts()).toEqual(["outra@gmail.test", "pessoa@example.test"]);
    expect((await call({ MARKETING_UNSUB_SECRET: SECRET }, "POST", q)).status).toBe(200);
    expect(await optOuts()).toHaveLength(2);
  });
});

describe("email waves", () => {
  const ADMIN = "admin-test-secret";
  const SECRET = "unsub-test-secret";
  const wave = (env: Record<string, unknown>, json: unknown, secret = ADMIN) =>
    call(env, "POST", "/api/admin/founder/wave", {
      json,
      headers: { "x-founder-admin-secret": secret, origin: "http://test" },
    }).then((r) => ({ status: r.status, json: JSON.parse(r.text) }));

  async function audience() {
    const pt = await account("pt@example.test", { locale: "pt-BR" });
    const en = await account("en@example.test", { locale: "en" });
    const es = await account("es@example.test", { locale: "es" });
    await account("demo@example.test", { demo: true });
    await account("flag@example.test", { internal: true });
    await account("time@interno.test");
    await account("nova@example.test", { verified: false });
    await account("saiu@example.test");
    await h.db.prepare("INSERT INTO marketing_opt_outs (email) VALUES ('saiu@example.test')").run();
    const lifetime = await account("vitalicio@example.test");
    await h.db
      .prepare(
        "INSERT INTO entitlements (id, user_id, key, source) VALUES (?1, ?2, 'ai:assistant', 'billing_lifetime')",
      )
      .bind(`founder_${randomUUID()}`, lifetime.id)
      .run();
    return { pt, en, es };
  }

  it("without the secret the route does not exist; a wrong secret is rejected", async () => {
    h = await makeHarness();
    expect((await wave({}, { wave: 1 })).status).toBe(404);
    expect((await wave({ FOUNDER_ADMIN_SECRET: ADMIN }, { wave: 1 }, "errado")).status).toBe(403);
  });

  it("dry run counts by language and by reason, without listing emails or writing", async () => {
    h = await makeHarness();
    const seededDemos = (await h.db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE is_demo = 1")
      .first<{ n: number }>())!.n;
    await audience();
    const env = { FOUNDER_ADMIN_SECRET: ADMIN, INTERNAL_EMAIL_DOMAINS: "interno.test" };
    const res = await wave(env, { wave: 1 });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      mode: "dry-run",
      eligible: 3,
      to_send: { pt: 1, en: 2 },
      excluded: { demo: seededDemos + 1, internal: 2, unverified: 1, opted_out: 1, lifetime: 1 },
    });
    expect(JSON.stringify(res.json)).not.toContain("@");
    const rows = await h.db.prepare("SELECT COUNT(*) AS n FROM founder_email_sends").first<{ n: number }>();
    expect(rows!.n).toBe(0);
  });

  it("send requires confirmation, the batch on and before the end; sends once per account with unsubscribe and never duplicates", async () => {
    h = await makeHarness();
    const people = await audience();
    const box = mailbox();
    const base = {
      FOUNDER_ADMIN_SECRET: ADMIN,
      INTERNAL_EMAIL_DOMAINS: "interno.test",
      EMAIL: box.EMAIL,
      FOUNDER_SUPPORT_EMAIL: "support@example.test",
    };
    expect(
      (await wave({ ...base, FOUNDER_BATCH_ACTIVE: "1" }, { wave: 1, mode: "send", confirm: "SEND-WAVE-1" })).json,
    ).toEqual({ error: "unsubscribe_secret_missing" });
    const env = { ...base, MARKETING_UNSUB_SECRET: SECRET };
    expect((await wave({ ...env, FOUNDER_BATCH_ACTIVE: "1" }, { wave: 1, mode: "send" })).json).toEqual({
      error: "confirm_required",
    });
    expect(
      (await wave({ ...env, FOUNDER_BATCH_ACTIVE: "1" }, { wave: 1, mode: "send", confirm: "SEND-WAVE-2" })).json,
    ).toEqual({ error: "confirm_required" });
    expect(
      (await wave({ ...env, FOUNDER_BATCH_ACTIVE: "preview" }, { wave: 1, mode: "send", confirm: "SEND-WAVE-1" })).json,
    ).toEqual({ error: "batch_not_active" });
    expect(
      (await wave({ ...env, FOUNDER_BATCH_ACTIVE: "1" }, { wave: 1, mode: "send", confirm: "SEND-WAVE-1", limit: 51 }))
        .status,
    ).toBe(400);
    expect(box.sent).toHaveLength(0);

    const on = { ...env, FOUNDER_BATCH_ACTIVE: "1" };
    const first = await wave(on, { wave: 1, mode: "send", confirm: "SEND-WAVE-1", limit: 2 });
    expect(first.json).toMatchObject({ sent: 2, failed: 0, remaining: 1 });
    const second = await wave(on, { wave: 1, mode: "send", confirm: "SEND-WAVE-1" });
    expect(second.json).toMatchObject({ sent: 1, remaining: 0, failed_retryable: 0 });
    expect((await wave(on, { wave: 1, mode: "send", confirm: "SEND-WAVE-1" })).json).toMatchObject({
      sent: 0,
      remaining: 0,
    });
    expect(box.sent.map((m) => m.to).sort()).toEqual(["en@example.test", "es@example.test", "pt@example.test"]);

    const ptMail = box.sent.find((m) => m.to === "pt@example.test")!;
    expect(ptMail.subject).toBe("eutimea 2027 + lote vitalício de dezembro");
    expect(ptMail.from).toEqual({ email: "no-reply@eutimea.com", name: "eutimea" });
    expect(ptMail.replyTo).toBe("support@example.test");
    const link = `https://eutimea.com/api/public/unsubscribe?u=${people.pt.id}&t=${await unsubscribeToken(SECRET, people.pt.id)}&l=pt`;
    expect(ptMail.text.endsWith(`Clique aqui para se descadastrar: ${link}`)).toBe(true);
    expect(ptMail.text).not.toContain("pt@example.test");
    expect(ptMail.headers).toEqual({
      "List-Unsubscribe": `<${link}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(box.sent.find((m) => m.to === "es@example.test")!.subject).toBe("eutimea 2027 + December Lifetime batch");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FOUNDER_END);
    expect((await wave(on, { wave: 2, mode: "send", confirm: "SEND-WAVE-2" })).json).toEqual({ error: "batch_ended" });
  });

  it("a failure becomes 'failed' and is retried; a stuck reservation is not resent on its own", async () => {
    h = await makeHarness();
    const a = await account("a@example.test");
    const b = await account("b@example.test", { locale: "en" });
    await h.db
      .prepare("INSERT INTO founder_email_sends (wave, user_id, status) VALUES (3, ?1, 'reserved')")
      .bind(b.id)
      .run();
    const env = { FOUNDER_ADMIN_SECRET: ADMIN, MARKETING_UNSUB_SECRET: SECRET, FOUNDER_BATCH_ACTIVE: "1" };
    const down = mailbox(true);
    expect(
      (await wave({ ...env, EMAIL: down.EMAIL }, { wave: 3, mode: "send", confirm: "SEND-WAVE-3" })).json,
    ).toMatchObject({ sent: 0, failed: 1, remaining: 0, failed_retryable: 1 });
    const up = mailbox();
    expect(
      (await wave({ ...env, EMAIL: up.EMAIL }, { wave: 3, mode: "send", confirm: "SEND-WAVE-3" })).json,
    ).toMatchObject({ sent: 1, failed: 0, failed_retryable: 0 });
    expect(up.sent.map((m) => m.to)).toEqual(["a@example.test"]);
    expect(up.sent[0]!.subject).toBe("Últimas 48h: eutimea Vitalício encerra amanhã");
    const status = await h.db
      .prepare("SELECT user_id, status FROM founder_email_sends WHERE wave = 3 ORDER BY status")
      .all<{ user_id: string; status: string }>();
    expect(status.results).toEqual([
      { user_id: b.id, status: "reserved" },
      { user_id: a.id, status: "sent" },
    ]);
  });

  it("test sends PT and EN only to the author's address, with a real unsubscribe if the account exists", async () => {
    h = await makeHarness();
    await account("pessoa@example.test");
    const own = await account("dono@interno.test");
    const box = mailbox();
    const res = await wave(
      { FOUNDER_ADMIN_SECRET: ADMIN, MARKETING_UNSUB_SECRET: SECRET, EMAIL: box.EMAIL },
      { wave: 2, mode: "test" },
    );
    expect(res.json).toMatchObject({ mode: "test", sent: 2, failed: 0 });
    expect(box.sent.map((m) => [m.to, m.subject])).toEqual([
      ["dono@interno.test", "Faltam 9 dias para fechar o lote vitalício do eutimea"],
      ["dono@interno.test", "9 days left for eutimea Lifetime ($19)"],
    ]);
    expect(box.sent[0]!.text).toContain(`u=${own.id}`);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM founder_email_sends").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("account deletion", () => {
  it("deletes Pix orders (by account and by email), sends and unsubscribes of the account", async () => {
    h = await makeHarness();
    const user = await account("Apagar@Example.test");
    const other = await account("fica@example.test");
    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO founder_pix_requests (id, account_email, payer_info, user_id) VALUES ('p1', 'x@example.test', 'a', ?1)",
        )
        .bind(user.id),
      h.db.prepare(
        "INSERT INTO founder_pix_requests (id, account_email, payer_info, user_id) VALUES ('p2', 'apagar@example.test', 'a', NULL)",
      ),
      h.db
        .prepare(
          "INSERT INTO founder_pix_requests (id, account_email, payer_info, user_id) VALUES ('p3', 'fica@example.test', 'a', ?1)",
        )
        .bind(other.id),
      h.db.prepare("INSERT INTO founder_email_sends (wave, user_id, status) VALUES (1, ?1, 'sent')").bind(user.id),
      h.db.prepare("INSERT INTO founder_email_sends (wave, user_id, status) VALUES (1, ?1, 'sent')").bind(other.id),
      h.db.prepare("INSERT INTO marketing_opt_outs (email) VALUES ('apagar@example.test')"),
      h.db.prepare("INSERT INTO marketing_opt_outs (email) VALUES ('fica@example.test')"),
    ]);
    const del = await h.request(user.token, "DELETE", "/api/auth/me", {}, { origin: "http://test" });
    expect(del.status).toBe(200);
    const ids = (
      await h.db.prepare("SELECT id FROM founder_pix_requests ORDER BY id").all<{ id: string }>()
    ).results.map((r) => r.id);
    expect(ids).toEqual(["p3"]);
    expect((await h.db.prepare("SELECT user_id FROM founder_email_sends").all<{ user_id: string }>()).results).toEqual([
      { user_id: other.id },
    ]);
    expect((await h.db.prepare("SELECT email FROM marketing_opt_outs").all<{ email: string }>()).results).toEqual([
      { email: "fica@example.test" },
    ]);
  });
});

// Regression guard: an end before the right day would close the batch early.
it("batch dates in UTC", () => {
  expect(new Date(FOUNDER_END).toISOString()).toBe("2027-01-01T03:00:00.000Z");
  expect(BEFORE).toBeLessThan(FOUNDER_END);
});
