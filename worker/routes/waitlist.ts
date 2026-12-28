// worker/routes/waitlist.ts — lista de espera do app de celular (montada em /api/waitlist).
//
// PÚBLICA de propósito: quem chega da rede social e quer saber do app ainda não tem conta — pedir
// cadastro pra entrar numa lista de "avise-me" seria trocar o pedido pequeno pelo grande.
//
// Defesas, na ordem: rate limit por IP (worker/index.ts) → Turnstile (mesmo regime do /register:
// exigido só quando o segredo existe no ambiente) → UNIQUE no e-mail. O endereço vira minúsculas
// e sem espaço ANTES de gravar; pedir duas vezes atualiza a linha em vez de duplicar.
//
// Sem anti-enumeração aqui (e é decisão, não esquecimento): a resposta é a MESMA pra e-mail novo
// e repetido — {ok:true} —, então este endpoint não responde "esta pessoa está na lista".

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { waitlistSchema, waitlistPlatformSchema } from "../../shared/schemas";
import type { AppBindings } from "../env";
import { verifyTurnstile } from "../lib/turnstile";

export const waitlistRoutes = new Hono<AppBindings>();

waitlistRoutes.post("/", zValidator("json", waitlistSchema), async (c) => {
  const { email, platform, contact, contact_channel, locale, turnstile_token } = c.req.valid("json");

  if (c.env.TURNSTILE_SECRET_KEY) {
    const human =
      !!turnstile_token &&
      (await verifyTurnstile(turnstile_token, c.env.TURNSTILE_SECRET_KEY, c.req.header("CF-Connecting-IP"), {
        action: "waitlist",
        hostname: new URL(c.req.url).hostname,
      }));
    if (!human) return c.json({ error: "captcha_failed" }, 422);
  }

  const normEmail = email.trim().toLowerCase();
  const trimmedContact = contact?.trim() || null;
  // Canal sem número/perfil não é canal: escolher "WhatsApp" e deixar o campo vazio volta a ser
  // 'email' — assim a lista nunca diz "chame no WhatsApp" sem ter um WhatsApp pra chamar.
  const channel = trimmedContact ? (contact_channel ?? "email") : "email";

  // Voltar e mandar de novo (trocou de aparelho, lembrou do Instagram) atualiza a MESMA linha —
  // a lista tem uma pessoa por endereço, e o que vale é a última coisa que ela disse.
  await c.env.DB.prepare(
    `INSERT INTO app_waitlist (id, email, contact_channel, contact, platform, locale, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(email) DO UPDATE SET
       contact_channel = excluded.contact_channel,
       contact = excluded.contact,
       -- COALESCE, nunca sobrescrita cega: quem já tinha dito o sistema (na confirmação) não
       -- perde essa resposta só por mandar o formulário de novo sem ela.
       platform = COALESCE(excluded.platform, app_waitlist.platform),
       locale = excluded.locale`,
  )
    .bind(crypto.randomUUID(), normEmail, channel, trimmedContact, platform ?? null, locale ?? null, Date.now())
    .run();

  return c.json({ ok: true });
});

// POST /platform {email, platform} — o complemento da tela de CONFIRMAÇÃO ("qual celular você
// usa?"), perguntado depois do envio pra não cobrar uma decisão a mais de quem só queria deixar
// o contato.
//
// SEM captcha de propósito, e pode: isto é um UPDATE puro. E-mail que não está na lista não vira
// linha nenhuma — então não existe caminho daqui pra dentro da lista sem passar pelo Turnstile.
// Responde sempre {ok:true}, exista o endereço ou não: assim também não vira oráculo de "quem
// está na lista?". O único poder de quem chutasse um e-mail alheio seria trocar Android por
// iPhone numa linha, e o teto por IP já limita a brincadeira.
waitlistRoutes.post("/platform", zValidator("json", waitlistPlatformSchema), async (c) => {
  const { email, platform } = c.req.valid("json");
  await c.env.DB.prepare("UPDATE app_waitlist SET platform = ?1 WHERE email = ?2")
    .bind(platform, email.trim().toLowerCase())
    .run();
  return c.json({ ok: true });
});
