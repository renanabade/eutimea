// worker/middleware/requireVerifiedEmail.ts — porta das funções que só abrem com e-mail confirmado.
//
// Por que existe: algumas rotas custam caro ou falam com o mundo de fora em nome da conta —
// buscar uma URL arbitrária (`/agenda/ics/fetch`), conversar com a API do Google, montar um dump
// inteiro. Numa conta de e-mail descartável isso é servidor de graça pra quem nunca vai voltar.
// Confirmar o e-mail é o custo mínimo que separa gente de script, sem pedir documento nem cartão.
//
// O gate mora AQUI, no servidor, e não na tela: esconder o botão é cortesia com quem usa, não
// segurança — quem quiser abusar chama a rota direto. A tela só explica o que o servidor decide.
//
// Quem entra com Google já nasce confirmado (worker/routes/auth.ts): o Google só devolve
// `email_verified`, então cobrar de novo seria pedir prova do que já foi provado.

import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../env";

/** 403 com um código PRÓPRIO — o cliente precisa distinguir isto de "sessão caiu" (401) pra
 *  oferecer o reenvio em vez de mandar a pessoa logar de novo. */
export const requireVerifiedEmail: MiddlewareHandler<AppBindings> = async (c, next) => {
  const row = await c.env.DB.prepare("SELECT email_verified_at FROM users WHERE id = ?1")
    .bind(c.var.userId)
    .first<{ email_verified_at: string | null }>();

  if (!row?.email_verified_at) return c.json({ error: "email_not_verified" }, 403);

  await next();
};
