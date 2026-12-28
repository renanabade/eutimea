// worker/founder/routes.ts — Lote Fundador 2027 (worker/founder).
//
//   founderPageRoutes   /fundador, /founder (HTML do Worker) e o POST do formulário Pix
//   founderPublicRoutes /api/public/founder (banner) e /api/public/unsubscribe
//   founderAdminRoutes  /api/admin/founder/wave (segredo de operador)

import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppBindings, Env } from "../env";
import { rateLimit } from "../middleware/ratelimit";
import { sendEmail } from "../lib/email";
import { safeEqualStrings } from "../lib/safeEqual";
import { FOUNDER_END, founderState } from "../../shared/founder";
import { accountEmails, activationSqlForUser, findAccountByEmail, founderSold } from "./accounts";
import { founderPix } from "./brcode";
import {
  COPY_SCRIPT,
  closedPage,
  notFoundPage,
  offerPageEn,
  offerPagePt,
  pixConfirmationPage,
  pixUnavailablePage,
  unsubscribeAskPage,
  unsubscribeDonePage,
  unsubscribeInvalidPage,
  type PageLang,
} from "./page";
import { validUnsubscribeToken } from "./unsubscribe";
import { sendWave, sendWaveTest, wavePlan } from "./wave";
import type { FounderWave } from "./emails";

const ALERT_DAILY_CAP = 100;
const REQUEST_DAILY_CAP = 1000;

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "cross-origin-resource-policy": "same-origin",
};

function html(c: Context<AppBindings>, body: string, status: 200 | 400 | 404 | 429 | 503 = 200) {
  return c.body(body, status, HTML_HEADERS);
}

function supportEmail(env: Env): string {
  return env.FOUNDER_SUPPORT_EMAIL?.trim() || "support@eutimea.com";
}

function stripeUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && url.hostname === "buy.stripe.com" && url.pathname.length > 1 ? url.href : null;
  } catch {
    return null;
  }
}

async function currentState(env: Env) {
  return founderState(env.FOUNDER_BATCH_ACTIVE, Date.now(), await founderSold(env.DB));
}

// --- Páginas ---------------------------------------------------------------------------------

export const founderPageRoutes = new Hono<AppBindings>();

founderPageRoutes.get("/fundador/copiar.js", (c) =>
  c.body(COPY_SCRIPT, 200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=300",
  }),
);

async function renderOffer(
  c: Context<AppBindings>,
  lang: PageLang,
  extra: { formError?: string; values?: { account_email?: string; payer_info?: string } } = {},
  status: 200 | 400 | 429 = 200,
) {
  const state = await currentState(c.env);
  if (!state.visible) return html(c, notFoundPage(lang), 404);
  const preview = state.mode === "preview";
  if (state.closed) return html(c, closedPage(lang, state.closed, supportEmail(c.env), preview));
  const data = {
    lang,
    preview,
    supportEmail: supportEmail(c.env),
    pix: lang === "pt" ? founderPix(c.env) : null,
    stripeUrl: stripeUrl(lang === "pt" ? c.env.FOUNDER_STRIPE_BRL_URL : c.env.FOUNDER_STRIPE_USD_URL),
    ...extra,
  };
  return html(c, lang === "pt" ? offerPagePt(data) : offerPageEn(data), status);
}

for (const path of ["/fundador", "/fundador/"]) founderPageRoutes.get(path, (c) => renderOffer(c, "pt"));
for (const path of ["/founder", "/founder/"]) founderPageRoutes.get(path, (c) => renderOffer(c, "en"));

/** Texto livre do formulário vira UMA linha: controle (inclui \t, \r, \n), separadores de linha e
 *  parágrafo (U+2028/U+2029, U+0085) e marcas bidi viram espaço. Sem isso, quem preenche o
 *  formulário poderia montar dentro do alerta um bloco falso de "SQL de ativação". */
export function singleLine(value: string): string {
  return value
    .replace(/[\p{Cc}\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

const pixForm = z.object({
  account_email: z.string().trim().toLowerCase().max(254).email(),
  payer_info: z.string().transform(singleLine).pipe(z.string().min(3).max(200)),
  website: z.string().max(200).optional(),
});

const pixLimiter = rateLimit("founder_pix", 5, 600_000);

async function handlePix(c: Context<AppBindings>) {
  const env = c.env;
  const state = await currentState(env);
  if (!state.visible) return html(c, notFoundPage("pt"), 404);
  if (!state.formAccepts)
    return html(
      c,
      pixUnavailablePage(supportEmail(env), state.mode === "preview"),
      state.mode === "preview" ? 200 : 503,
    );

  let allowed = false;
  const limited = await pixLimiter(c, async () => {
    allowed = true;
  });
  if (!allowed)
    return limited
      ? renderOffer(c, "pt", { formError: "Muitas tentativas. Espere alguns minutos e tente de novo." }, 429)
      : html(c, notFoundPage("pt"), 429);

  let raw: Record<string, unknown> = {};
  try {
    const form = await c.req.parseBody();
    raw = { account_email: form.account_email, payer_info: form.payer_info, website: form.website };
  } catch {
    /* corpo ilegível cai na validação abaixo */
  }
  const parsed = pixForm.safeParse({
    account_email: typeof raw.account_email === "string" ? raw.account_email : "",
    payer_info: typeof raw.payer_info === "string" ? raw.payer_info : "",
    website: typeof raw.website === "string" ? raw.website : undefined,
  });
  if (!parsed.success) {
    const values = {
      account_email: typeof raw.account_email === "string" ? raw.account_email.slice(0, 254) : "",
      payer_info: typeof raw.payer_info === "string" ? raw.payer_info.slice(0, 200) : "",
    };
    return renderOffer(
      c,
      "pt",
      { formError: "Confira o e-mail da conta e o nome de quem fez o Pix com o horário aproximado.", values },
      400,
    );
  }
  // Honeypot preenchido: robô. Mesma tela de sucesso, nada gravado.
  if (parsed.data.website) return html(c, pixConfirmationPage(supportEmail(env)));

  const db = env.DB;
  const today = await db
    .prepare("SELECT COUNT(*) AS n FROM founder_pix_requests WHERE created_at > datetime('now', '-1 day')")
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= REQUEST_DAILY_CAP) return html(c, pixUnavailablePage(supportEmail(env), false), 503);

  const { account_email: email, payer_info: payer } = parsed.data;
  const recent = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM founder_pix_requests WHERE account_email = ?1 AND created_at > datetime('now', '-10 minutes')",
    )
    .bind(email)
    .first<{ n: number }>();
  const userId = await findAccountByEmail(db, email);
  // Grava primeiro: a falha do alerta não pode perder o pedido.
  await db
    .prepare("INSERT INTO founder_pix_requests (id, account_email, payer_info, user_id) VALUES (?1, ?2, ?3, ?4)")
    .bind(crypto.randomUUID(), email, payer, userId)
    .run();

  const shouldAlert = (recent?.n ?? 0) === 0 && (today?.n ?? 0) < ALERT_DAILY_CAP;
  const alertTo = env.MOD_EMAIL?.trim();
  if (shouldAlert && alertTo) {
    const sql = userId ? activationSqlForUser(userId) : null;
    // O que a pessoa digitou fica num bloco marcado e em uma linha só (singleLine); o SQL vem
    // depois, montado aqui com o user_id lido do banco.
    const text = [
      "Novo pedido de ativação por Pix (Lote Fundador 2027).",
      "",
      "CONFIRA O PIX NO BANCO antes de ativar.",
      "",
      "=== TEXTO DIGITADO NO FORMULÁRIO (NÃO CONFIÁVEL: nunca copie nada deste bloco para o banco) ===",
      `E-mail da conta informado: «${singleLine(email)}»`,
      `Quem pagou e horário: «${payer}»`,
      "=== FIM DO TEXTO DIGITADO ===",
      "",
      sql
        ? `Conta encontrada. SQL de ativação gerado pelo servidor com o user_id do banco (D1 de produção):\n\n${sql}`
        : "NENHUMA conta encontrada com esse e-mail. Confirme o e-mail com a pessoa antes de ativar (worker/founder).",
    ].join("\n");
    const ok = await sendEmail(env, { to: alertTo, subject: "Pix do Lote Fundador para conferir", text });
    if (!ok) console.error("founder_pix_alert_failed");
  }
  return html(c, pixConfirmationPage(supportEmail(env)));
}

founderPageRoutes.post("/fundador", handlePix);
founderPageRoutes.post("/fundador/", handlePix);

// --- API pública -----------------------------------------------------------------------------

export const founderPublicRoutes = new Hono<AppBindings>();

founderPublicRoutes.get("/founder", async (c) => {
  const state = await currentState(c.env);
  return c.json({ banner: state.banner && Date.now() < FOUNDER_END });
});

function unsubLang(value: string | undefined): PageLang {
  return value === "pt" ? "pt" : "en";
}

founderPublicRoutes.get("/unsubscribe", async (c) => {
  const lang = unsubLang(c.req.query("l"));
  const userId = c.req.query("u") ?? "";
  const token = c.req.query("t") ?? "";
  if (!(await validUnsubscribeToken(c.env.MARKETING_UNSUB_SECRET, userId, token)))
    return html(c, unsubscribeInvalidPage(lang), 400);
  const action = `/api/public/unsubscribe?${new URLSearchParams({ u: userId, t: token, l: lang }).toString()}`;
  return html(c, unsubscribeAskPage(lang, action));
});

// POST: o botão da página e o "one-click" do provedor de e-mail (RFC 8058, sem Origin). Fora do
// csrf() de propósito: quem autentica é o token assinado.
founderPublicRoutes.post("/unsubscribe", async (c) => {
  const lang = unsubLang(c.req.query("l"));
  const userId = c.req.query("u") ?? "";
  const token = c.req.query("t") ?? "";
  if (!(await validUnsubscribeToken(c.env.MARKETING_UNSUB_SECRET, userId, token)))
    return html(c, unsubscribeInvalidPage(lang), 400);
  const emails = await accountEmails(c.env.DB, userId);
  if (emails.length) {
    await c.env.DB.batch(
      emails.map((email) =>
        c.env.DB.prepare("INSERT OR IGNORE INTO marketing_opt_outs (email) VALUES (?1)").bind(email),
      ),
    );
  }
  return html(c, unsubscribeDonePage(lang));
});

// --- Admin -----------------------------------------------------------------------------------

export const founderAdminRoutes = new Hono<AppBindings>();

const waveBody = z.object({
  wave: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  mode: z.enum(["dry-run", "test", "send"]).default("dry-run"),
  confirm: z.string().max(40).optional(),
  limit: z.number().int().min(1).max(50).default(40),
});

founderAdminRoutes.post("/wave", async (c) => {
  const secret = c.env.FOUNDER_ADMIN_SECRET;
  if (!secret) return c.json({ error: "not_found" }, 404);
  if (!(await safeEqualStrings(c.req.header("x-founder-admin-secret") ?? "", secret)))
    return c.json({ error: "forbidden" }, 403);
  let json: unknown;
  try {
    json = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = waveBody.safeParse(json);
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
  const { mode, confirm, limit } = parsed.data;
  const wave = parsed.data.wave as FounderWave;

  if (mode === "dry-run") {
    const plan = await wavePlan(c.env, wave);
    const byLang = { pt: 0, en: 0 };
    for (const r of [...plan.fresh, ...plan.retry]) byLang[r.lang]++;
    return c.json({
      mode,
      wave,
      eligible: plan.recipients.length,
      to_send: byLang,
      already_sent_or_reserved: plan.done,
      failed_retryable: plan.retry.length,
      excluded: plan.excluded,
    });
  }

  // Sem segredo de descadastro nenhum e-mail sai: todo envio precisa do link.
  if (!c.env.MARKETING_UNSUB_SECRET) return c.json({ error: "unsubscribe_secret_missing" }, 409);

  if (mode === "test") {
    const own = await findAccountByEmail(c.env.DB, c.env.MOD_EMAIL?.trim() || "");
    return c.json({ mode, wave, ...(await sendWaveTest(c.env, wave, own)) });
  }

  if (confirm !== `SEND-WAVE-${wave}`) return c.json({ error: "confirm_required" }, 400);
  const state = await currentState(c.env);
  if (state.mode !== "on") return c.json({ error: "batch_not_active" }, 409);
  if (state.closed) return c.json({ error: state.closed === "ended" ? "batch_ended" : "batch_sold_out" }, 409);
  return c.json({ mode, wave, ...(await sendWave(c.env, wave, limit)) });
});
