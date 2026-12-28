// worker/routes/adminCrypto.ts — ativação da cifra OBRIGATÓRIA (docs/ENCRYPTION.md, item A da
// revisão de segurança pré-produção). Rota de OPERADOR, não de usuário: não vive atrás de sessão
// de conta (nenhuma pessoa "ativa a cifra pelo app") — vive atrás de um segredo próprio
// (`CRYPTO_ADMIN_SECRET`, Workers Secret, mesmo padrão de STRIPE_SECRET_KEY/TURNSTILE_SECRET_KEY),
// comparado em TEMPO CONSTANTE (worker/lib/safeEqual.ts) pra não vazar o segredo por timing.
//
// Por que uma rota HTTP e não só um SQL direto: dá pra automatizar (CI, runbook) sem exigir acesso
// de console ao D1 pra este passo específico — mas o botão de DESLIGAR de propósito NÃO existe
// aqui nem em lugar nenhum do código (worker/lib/contentCrypto.ts activateCryptoState só anda
// off→active). Reverter é SQL direto, deliberado, fora do código — ver a migration 0024.
//
// Montada em worker/index.ts SEM `requireAuth` (não é uma ação de conta) e com rate limit (mesma
// família de risco de /auth/reset: sem sessão, tateável por força bruta no segredo).

import { Hono } from "hono";
import type { AppBindings } from "../env";
import {
  activateCryptoState,
  backfillRescueWraps,
  contentCryptoEnabled,
  getCryptoState,
  runCryptoSelfTest,
} from "../lib/contentCrypto";
import { safeEqualStrings } from "../lib/safeEqual";

export const adminCryptoRoutes = new Hono<AppBindings>();

/** Verifica o header `x-crypto-admin-secret` contra `env.CRYPTO_ADMIN_SECRET`, em tempo constante.
 *  Sem o segredo CONFIGURADO no ambiente, a rota NUNCA autoriza nada (fail-closed) — não existe
 *  "modo aberto" por engano de configuração. */
async function isAuthorized(secret: string | undefined, given: string): Promise<boolean> {
  if (!secret) return false;
  return safeEqualStrings(given, secret);
}

/** GET /admin/crypto/state — visibilidade pro runbook (confirma o estado antes/depois de ativar,
 *  sem precisar de acesso direto ao D1). Não revela segredo nenhum, mas ainda exige o header —
 *  simetria com /activate e nenhuma superfície nova sem proteção. */
adminCryptoRoutes.get("/state", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  const state = await getCryptoState(c.env.DB);
  return c.json({ state, content_kek_present: contentCryptoEnabled(c.env) });
});

/** POST /admin/crypto/activate — liga 'active' (mão única, ver worker/lib/contentCrypto.ts). Passo
 *  10 do runbook de deploy (docs/ENCRYPTION.md): só depois do backfill ter convertido o dado
 *  legado, senão contas ainda não convertidas passariam a 503 na hora (Falha A é sobre proteger
 *  DEPOIS de pronto, não sobre travar a migração). */
adminCryptoRoutes.post("/activate", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  if (!contentCryptoEnabled(c.env)) return c.json({ error: "content_kek_missing" }, 422);
  const state = await activateCryptoState(c.env.DB, c.env);
  return c.json({ state });
});

/** POST /admin/crypto/selftest — passo 11 do runbook (docs/ENCRYPTION.md): prova, DEPOIS da
 *  KEK estar no ar (passo 10) e ANTES de virar o estado pra 'active' (passo 12, ponto de não
 *  retorno), que encrypt → decrypt → compara fecha corretamente. Roda inteiro com uma DEK
 *  EFÊMERA em memória (worker/lib/contentCrypto.ts runCryptoSelfTest) — nunca chama
 *  `getOrCreateDek`, nunca grava nada no banco, nunca toca em conta de usuário. Devolve também o
 *  estado atual e um fingerprint da KEK (nunca a chave) pra conferir a cópia de recuperação do
 *  passo 4. 422 quando algum dos testes falha — nunca 200 com um `checks` parcialmente falso. */
adminCryptoRoutes.post("/selftest", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  const result = await runCryptoSelfTest(c.env.DB, c.env);
  return c.json(result, result.ok ? 200 : 422);
});

/** POST /admin/crypto/rescue-backfill — fecha o SEGUNDO envelope das DEKs que nasceram antes da
 *  migration 0045, e re-fecha as que ainda apontam pra uma pública de resgate antiga (trocar a
 *  chave de resgate é rodar isto de novo).
 *
 *  Lê e regrava `content_keys` — nunca toca em conteúdo. Em lotes: repita até `remaining` zerar.
 *  422 quando a chave de resgate está ausente ou com impressão digital divergente: embrulhar as
 *  DEKs com uma pública que o cofre não guarda é pior que não embrulhar, porque parece feito. */
adminCryptoRoutes.post("/rescue-backfill", async (c) => {
  const given = c.req.header("x-crypto-admin-secret") ?? "";
  if (!(await isAuthorized(c.env.CRYPTO_ADMIN_SECRET, given))) return c.json({ error: "forbidden" }, 403);
  const result = await backfillRescueWraps(c.env.DB, c.env);
  return c.json(result, result.ok ? 200 : 422);
});
