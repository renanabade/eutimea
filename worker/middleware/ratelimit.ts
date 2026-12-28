// worker/middleware/ratelimit.ts — sliding window EM MEMÓRIA por IP, só p/ rotas de auth.
//
// HONESTIDADE sobre o alcance: o Map vive no isolate. Cada PoP da Cloudflare (e cada novo
// isolate após evict/deploy) começa do zero — um atacante distribuído entre PoPs não é
// contido por isto. É a camada barata que segura o caso comum (script batendo no mesmo
// endpoint pelo mesmo caminho); em PRODUÇÃO deve-se somar uma regra de Rate Limiting do
// WAF no painel da Cloudflare (essa sim conta na borda inteira). Para o beta de 5–10
// pessoas, o custo de algo mais forte (Durable Object/KV) não se justifica ainda.

import type { Context, Next } from "hono";
import type { AppBindings } from "../env";

// chave "regra:identidade" → timestamps (ms) dos hits dentro da janela.
const hits = new Map<string, number[]>();

// Teto de chaves distintas: sem isso, IPs forjados em massa incham o Map até o isolate
// morrer por memória. Ao estourar, esquecemos tudo — pior caso é UM burst extra por chave.
const MAX_KEYS = 10_000;

/**
 * Limita `max` requisições por `windowMs` por IP (CF-Connecting-IP; 'local' no dev, onde
 * o header não existe). Rotas autenticadas que representam consumo individual podem passar
 * `assistant`: nesse caso a chave é o userId, para que contas diferentes atrás do mesmo NAT não
 * consumam a cota uma da outra. Estourou → 429 {error:'rate_limited'} e o hit NÃO conta (senão
 * quem está bloqueado nunca sai do bloqueio dentro da janela).
 */
export function rateLimit(
  rule: string,
  max: number,
  windowMs: number,
  binding?: "RL_LOGIN" | "RL_REGISTER" | "RL_ICS_FETCH" | "RL_ASSISTANT",
) {
  return async (c: Context<AppBindings>, next: Next) => {
    const ip = c.req.header("CF-Connecting-IP") ?? "local";
    const identity = rule === "assistant" && c.var.userId ? c.var.userId : ip;
    const key = `${rule}:${identity}`;

    // 1) BORDA: se o binding existe (produção), ele conta em toda a PoP — mais forte que o Map,
    //    resistente a evict de isolate e a atacante distribuído. `windowMs` aqui é ignorado: a
    //    janela é a do wrangler.toml (60s). Ausente (dev local) → cai no fallback abaixo.
    const edge = binding ? c.env[binding] : undefined;
    if (edge) {
      const { success } = await edge.limit({ key });
      if (!success) return c.json({ error: "rate_limited" }, 429);
      await next();
      return;
    }

    // 2) FALLBACK em memória (dev local / sem binding): janela deslizante por isolate.
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return c.json({ error: "rate_limited" }, 429);
    }

    if (hits.size >= MAX_KEYS && !hits.has(key)) hits.clear();
    recent.push(now);
    hits.set(key, recent);

    await next();
  };
}
