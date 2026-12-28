// worker/routes/keys.ts — guarda-volumes das CHAVES da cifra em repouso (fase 1, migrations/0019).
//
// O worker NUNCA decifra nada e nunca vê a master key em claro: ele guarda dois envelopes (a MK
// embrulhada pela senha e pelo recovery code) e as chaves de escopo embrulhadas pela MK. Toda
// query é escopada por user_id (CONTRACTS §9) — não existe rota que leia chave de outra conta.
//
// PUT é idempotente (upsert): re-embrulhar na troca de senha ou gerar um recovery code novo
// sobrescreve o envelope, nunca acumula. O estado da conta ('off' → 'migrating' → 'on') anda
// pelo PUT /state e só avança sob controle do cliente, que é quem sabe se o round-trip fechou.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import { putUserKeysSchema, putEncStateSchema, putContentKeySchema } from "../../shared/schemas";

export const keyRoutes = new Hono<AppBindings>();

interface UserKeysRow {
  mk_wrapped_pw: string;
  mk_wrapped_rc: string;
  enc_state: string;
  key_version: number;
}
interface ContentKeyRow {
  scope: string;
  wrapped_key: string;
}

/** GET /keys — o que ESTA conta precisa pra abrir o próprio conteúdo. Conta sem cifra responde
 *  'off' com envelopes nulos (o cliente decide se oferece ativar) — nunca 404, que faria o
 *  cliente tratar ausência de cifra como erro. */
keyRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const keys = await c.env.DB.prepare(
    "SELECT mk_wrapped_pw, mk_wrapped_rc, enc_state, key_version FROM user_keys WHERE user_id = ?1",
  )
    .bind(userId)
    .first<UserKeysRow>();
  const scopes = await c.env.DB.prepare("SELECT scope, wrapped_key FROM content_keys WHERE user_id = ?1")
    .bind(userId)
    .all<ContentKeyRow>();
  return c.json({
    keys: keys
      ? {
          mk_wrapped_pw: keys.mk_wrapped_pw,
          mk_wrapped_rc: keys.mk_wrapped_rc,
          enc_state: keys.enc_state,
          key_version: keys.key_version,
        }
      : { mk_wrapped_pw: null, mk_wrapped_rc: null, enc_state: "off", key_version: 1 },
    scopes: Object.fromEntries((scopes.results ?? []).map((r) => [r.scope, r.wrapped_key])),
  });
});

/** PUT /keys — grava/re-embrulha os DOIS envelopes da MK de uma vez. Sempre em par: um envelope
 *  sozinho deixaria a conta com um caminho de recuperação apontando pra uma MK que não existe. */
keyRoutes.put("/", zValidator("json", putUserKeysSchema), async (c) => {
  const userId = c.var.userId;
  const { mk_wrapped_pw, mk_wrapped_rc } = c.req.valid("json");
  await c.env.DB.prepare(
    `INSERT INTO user_keys (user_id, mk_wrapped_pw, mk_wrapped_rc) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET mk_wrapped_pw = ?2, mk_wrapped_rc = ?3, updated_at = datetime('now')`,
  )
    .bind(userId, mk_wrapped_pw, mk_wrapped_rc)
    .run();
  return c.json({ ok: true });
});

// Ordem estrita da máquina de estado. Uma transição só é aceita se ficar PARADA (idempotente,
// reenviar o mesmo estado nunca é erro) ou andar UM passo à frente — nunca pular etapa nem voltar.
const ENC_STATE_ORDER = ["off", "migrating", "on"] as const;

/** PUT /keys/state — 'off' → 'migrating' → 'on'. Recusa ligar a cifra ('on'/'migrating') sem
 *  envelope gravado: seria trancar a conta com uma chave que ninguém tem.
 *
 *  CHECKLIST_CIFRA falha #11: duas abas migrando ao mesmo tempo. A guarda de fundo é o CAS por
 *  hash em /writing/enc/commit (falha #10), mas 'off' → 'migrating' pular direto de 'on', ou
 *  'migrating' vindo de 'on', reabririam uma migração sobre conteúdo que já é só-cifrado — por
 *  isso a transição em si também é travada aqui, não só na UI (que pode mentir). Pular 'migrating'
 *  inteiro ('off' → 'on' direto) tem o mesmo problema visto de outro ângulo: seria declarar
 *  "só cifrado" sem o cliente nunca ter rodado o pipeline de cifrar+verificar+comitar. */
keyRoutes.put("/state", zValidator("json", putEncStateSchema), async (c) => {
  const userId = c.var.userId;
  const { enc_state } = c.req.valid("json");
  const row = await c.env.DB.prepare("SELECT enc_state FROM user_keys WHERE user_id = ?1")
    .bind(userId)
    .first<{ enc_state: string }>();
  if (!row) {
    if (enc_state === "off") return c.json({ ok: true, enc_state: "off" });
    return c.json({ error: "no_keys" }, 422);
  }

  const fromIdx = ENC_STATE_ORDER.indexOf(row.enc_state as (typeof ENC_STATE_ORDER)[number]);
  const toIdx = ENC_STATE_ORDER.indexOf(enc_state);
  const isNoop = enc_state === row.enc_state;
  const isForwardStep = fromIdx >= 0 && toIdx === fromIdx + 1;
  if (!isNoop && !isForwardStep) {
    return c.json({ error: "invalid_state_transition" }, 422);
  }

  await c.env.DB.prepare("UPDATE user_keys SET enc_state = ?2, updated_at = datetime('now') WHERE user_id = ?1")
    .bind(userId, enc_state)
    .run();
  return c.json({ ok: true, enc_state });
});

/** PUT /keys/scope — a chave de um escopo ('notes' na fase 1; futuro 'source:<id>'), embrulhada
 *  pela MK. Idempotente por (user_id, scope): trocar a senha re-embrulha só a MK, e o conteúdo
 *  nunca é re-cifrado.
 *
 *  Duas recusas em 422 (CHECKLIST_CIFRA PR1, falhas #6 e #8 — invariante forçada AQUI, não só na
 *  UI, porque a UI pode mentir):
 *   • conta demo (`is_demo=1`): cifrar quebraria o clone-demo — o Scott precisa continuar em
 *     claro pra qualquer visitante clonar a rotina exemplar.
 *   • escopo 'source:<id>' de uma fonte com QUALQUER linha em `source_members`: v1 não sabe
 *     entregar a chave de escopo pro convidado (isso é o D3 do checklist — fragmento de URL,
 *     PR futuro). Cifrar uma fonte compartilhada hoje trancaria os outros membros pra fora. */
keyRoutes.put("/scope", zValidator("json", putContentKeySchema), async (c) => {
  const userId = c.var.userId;
  const { scope, wrapped_key } = c.req.valid("json");

  const user = await c.env.DB.prepare("SELECT is_demo FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ is_demo: number }>();
  if (user?.is_demo === 1) return c.json({ error: "demo_account" }, 422);

  const sourceScope = /^source:(.+)$/.exec(scope);
  if (sourceScope) {
    const sourceId = sourceScope[1];
    const hasMembers = await c.env.DB.prepare("SELECT 1 FROM source_members WHERE source_id = ?1 LIMIT 1")
      .bind(sourceId)
      .first();
    if (hasMembers) return c.json({ error: "shared_not_supported" }, 422);
  }

  await c.env.DB.prepare(
    `INSERT INTO content_keys (id, user_id, scope, wrapped_key) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id, scope) DO UPDATE SET wrapped_key = ?4`,
  )
    .bind(crypto.randomUUID(), userId, scope, wrapped_key)
    .run();
  return c.json({ ok: true });
});
