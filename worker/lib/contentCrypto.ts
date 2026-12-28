// worker/lib/contentCrypto.ts — cifra de CONTEÚDO no Worker, regime 'server' (docs/ENCRYPTION.md).
//
// Envelope KEK/DEK: uma KEK raiz (env.CONTENT_KEK, Workers Secret — NUNCA no D1) embrulha uma DEK
// por (user_id, scope='server') guardada em `content_keys` (tabela de 0019, reaproveitada — o
// desenho de chave não muda, só QUEM guarda e usa a chave de conteúdo: antes só o cliente, agora
// também o Worker, num escopo próprio). O payload de campo (title_enc/body_enc etc.) é o MESMO
// formato do regime e2e — ver shared/fieldCrypto.ts — só a cifra em si nunca sai do Worker aqui.
//
// FALHA FECHADA (revisão de segurança pré-produção, migrations/0024_crypto_state.sql): a ausência
// de CONTENT_KEK sozinha NÃO basta pra decidir "grava/lê em claro" — o `env` pode sumir sem deixar
// rastro (deploy errado, secret apagado, rotação incompleta), e se isso acontecesse DEPOIS de a
// cifra já estar ativa, o comportamento antigo (degradar silenciosamente pra claro) recriaria
// exatamente o vazamento que este projeto existe pra eliminar. Por isso a decisão cruza DUAS
// fontes: o ESTADO PERSISTENTE no D1 (`app_crypto_state`, sobrevive a um deploy sem o segredo) e a
// PRESENÇA da KEK no ambiente atual:
//   • estado 'off'    + KEK ausente  → legado: grava/lê em claro (comportamento de sempre).
//   • estado 'off'    + KEK presente → preparação: escreve cifrado, ainda não EXIGE.
//   • estado 'active' + KEK presente → cifra OBRIGATÓRIA.
//   • estado 'active' + KEK ausente/inválida → ContentCryptoUnavailableError — NUNCA grava claro,
//     NUNCA lê como se estivesse tudo bem (worker/index.ts converte isto num 503 estável).
//   • QUALQUER estado + esta conta JÁ TEM uma DEK gravada (content_keys) + KEK ausente agora →
//     mesmo erro: a conta já tem conteúdo cifrado; fingir "sem cifra" corromperia ou esconderia o
//     que já existe, com ou sem `active` ligado globalmente.

import type { Env } from "../env";
import { timed } from "./serverTiming";
import {
  encryptField as encryptFieldRaw,
  decryptField as decryptFieldRaw,
  isEncryptedField,
  randomBytes,
  fromB64,
  toB64u,
  fromB64u,
} from "../../shared/fieldCrypto";

export type CryptoState = "off" | "active";

export { isEncryptedField };
// mesma assinatura do regime e2e (plain, key, table, rowId, field): a cifra de CAMPO é idêntica nos
// dois regimes, só a DEK vem de lugares diferentes. A decifração soma no Server-Timing (#47).
export const encryptField = encryptFieldRaw;
export const decryptField: typeof decryptFieldRaw = (...args) => timed("decrypt", () => decryptFieldRaw(...args));

/** Cifra LIGADA nesta instância (KEK presente)? Ausência de CONTENT_KEK = dev local sem segredo —
 *  OU um deploy que perdeu o segredo (ver ContentCryptoUnavailableError acima). */
export function contentCryptoEnabled(env: Env): boolean {
  return typeof env.CONTENT_KEK === "string" && env.CONTENT_KEK.length > 0;
}

/** Sinaliza "a cifra é obrigatória (ou já foi usada) aqui, mas a chave não está disponível AGORA".
 *  Quem chama NUNCA deve tratar isto como "beleza, segue em claro" nem "devolve campo vazio" — é
 *  exatamente o furo que este tipo fecha. worker/index.ts converte isto num 503 estável
 *  `{"error":"encrypted_content_unavailable"}` (item B do briefing desta rodada). */
export class ContentCryptoUnavailableError extends Error {
  constructor() {
    super("encrypted_content_unavailable");
    this.name = "ContentCryptoUnavailableError";
  }
}

// ── ESTADO PERSISTENTE (migrations/0024_crypto_state.sql) ──────────────────────────────────
// Singleton de 1 linha (id=1). Por que no D1 e não só "CONTENT_KEK existe?": ver o comentário do
// topo do arquivo — o D1 registra a INTENÇÃO separada da PRESENÇA da chave.
export async function getCryptoState(db: D1Database): Promise<CryptoState> {
  const row = await db.prepare("SELECT state FROM app_crypto_state WHERE id = 1").first<{ state: string }>();
  return row?.state === "active" ? "active" : "off";
}

/** Liga a cifra OBRIGATÓRIA. MÃO ÚNICA de propósito: não existe função nem rota irmã pra
 *  "desativar" — voltar a 'off' exige um UPDATE manual direto no D1 (ação deliberada de operador),
 *  nunca um efeito colateral de deploy ou de uma requisição (docs desta rodada, item A). Recusa
 *  ligar sem KEK configurada: ativar sem chave brickaria a conta inteira na hora (toda leitura ou
 *  escrita de Classe C passaria a 503 imediatamente). Idempotente: chamar de novo já 'active' é
 *  no-op (o `AND state = 'off'` simplesmente não acha a linha pra atualizar). */
export async function activateCryptoState(db: D1Database, env: Env): Promise<CryptoState> {
  if (!contentCryptoEnabled(env)) throw new ContentCryptoUnavailableError();
  await db
    .prepare(
      "UPDATE app_crypto_state SET state = 'active', activated_at = datetime('now') WHERE id = 1 AND state = 'off'",
    )
    .run();
  return "active";
}

// ── KEK (raiz) ──────────────────────────────────────────────────────────────────────────
// Cacheada por isolate: importKey custa uma volta de WebCrypto que não precisa repetir a cada
// request — a KEK não muda em runtime (só troca via novo deploy + `wrangler secret put`).
let kekCache: { raw: string; key: Promise<CryptoKey> } | null = null;

function importKek(kekB64: string): Promise<CryptoKey> {
  if (kekCache && kekCache.raw === kekB64) return kekCache.key;
  const bytes = fromB64(kekB64);
  const key = crypto.subtle.importKey("raw", bytes as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  kekCache = { raw: kekB64, key };
  return key;
}

// ── DEK por usuário (escopo 'server') ──────────────────────────────────────────────────────
// Cacheada em memória por isolate: Map user_id → CryptoKey já desembrulhada. Sem isso, toda
// leitura de LISTA (GET /writing devolve a árvore inteira) faria um SELECT + unwrap por linha —
// aqui é 1 SELECT (na pior vez, por request) e o resto é hit de cache dentro do mesmo isolate.
// Guarda a PROMESSA: uma lista decifrada em Promise.all num isolate frio pedia a mesma chave
// uma vez por linha antes da primeira resposta, e cada pedido virava um SELECT no D1.
const dekCache = new Map<string, Promise<CryptoKey | null>>();

const DEK_PREFIX = "eutk1"; // formato próprio (chave), não confundir com "eutc1"/"eutc2" (campo)

async function wrapDek(dek: Uint8Array, kek: CryptoKey): Promise<string> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, kek, dek as BufferSource),
  );
  return `${DEK_PREFIX}.${toB64u(iv)}.${toB64u(ct)}`;
}

async function unwrapDek(wrapped: string, kek: CryptoKey): Promise<Uint8Array> {
  const parts = wrapped.split(".");
  if (parts.length !== 3 || parts[0] !== DEK_PREFIX) {
    throw new Error(`content_keys.wrapped_key em formato desconhecido (esperava ${DEK_PREFIX}.*)`);
  }
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64u(parts[1]!) as BufferSource },
    kek,
    fromB64u(parts[2]!) as BufferSource,
  );
  return new Uint8Array(pt);
}

const RESCUE_PREFIX = "eutr1"; // envelope de RESGATE — RSA-OAEP traz o próprio aleatório, não leva IV

/** Impressão digital da pública de resgate: 16 hex do SHA-256 do SPKI. O mesmo cálculo do
 *  scripts/gerar-chave-resgate.mjs — se um dia divergirem, o selftest abaixo denuncia. */
export async function rescueFingerprint(spkiB64: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", fromB64(spkiB64) as BufferSource);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

/** Fecha o SEGUNDO envelope da DEK, com a pública de resgate (migrations/0045_kek_rescue.sql).
 *
 *  Devolve null quando não há chave de resgate configurada — a cifra segue funcionando igual, só
 *  sem rede de segurança.
 *
 *  E NÃO LANÇA, de propósito. O fail-closed deste módulo é sobre LER CONTEÚDO: ali, degradar em
 *  silêncio recria o vazamento que a cifra existe pra eliminar. Aqui é outra coisa — derrubar o
 *  cadastro de alguém porque a chave de RESGATE está malformada seria trocar uma rede de segurança
 *  por uma indisponibilidade. A coluna fica NULL, o índice parcial da 0045 enxerga, e o backfill
 *  fecha depois.
 *
 *  O risco disso é o silêncio virar hábito: uma pública com typo faria TODA conta nova nascer sem
 *  resgate, gritando num log que ninguém lê. Por isso a validação de verdade não mora aqui — mora
 *  no selftest (contentCryptoSelfTest), que confere a impressão digital e é passo obrigatório do
 *  runbook. Mecanismo, não vigilância. */
async function wrapDekRescue(dek: Uint8Array, env: Env): Promise<{ wrapped: string; fp: string } | null> {
  const spki = env.CONTENT_KEK_RESCUE_PUB;
  const fp = env.CONTENT_KEK_RESCUE_FP;
  if (!spki || !fp) return null;
  try {
    const pub = await crypto.subtle.importKey(
      "spki",
      fromB64(spki) as BufferSource,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    );
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, dek as BufferSource));
    return { wrapped: `${RESCUE_PREFIX}.${toB64u(ct)}`, fp };
  } catch (error) {
    console.error("kek_rescue_wrap_failed", error);
    return null;
  }
}

/** DEK do usuário pro escopo 'server' — busca em `content_keys`; se não existe, gera 32 bytes
 *  aleatórios, embrulha com a KEK e grava. Idempotente por UNIQUE(user_id, scope): se duas
 *  requisições concorrentes (mesmo isolate ou não) chegarem aqui juntas pela PRIMEIRA vez, o
 *  `ON CONFLICT ... DO NOTHING` faz quem perde a corrida do INSERT simplesmente relêr a linha
 *  que ganhou — nunca duas DEKs pra mesma conta, nunca um erro de constraint estourando a request.
 *
 *  Retorna `null` SÓ quando é seguro tratar como "sem cifra, comportamento de sempre" — ou seja,
 *  estado 'off' + KEK ausente + esta conta NUNCA teve uma DEK gravada. Em qualquer outra
 *  combinação onde a KEK não está disponível (estado 'active', ou conta que já tem content_keys),
 *  lança ContentCryptoUnavailableError — nunca finge que está tudo bem (item A/B desta rodada).
 *  KEK presente mas inválida (formato errado, tamanho errado, `wrapped_key` corrompida) também
 *  lança o mesmo erro, incondicional ao estado — uma chave que não abre nunca é "ok silencioso". */
export function getOrCreateDek(db: D1Database, env: Env, userId: string): Promise<CryptoKey | null> {
  const cached = dekCache.get(userId);
  if (cached) return cached;
  const loading = loadDek(db, env, userId);
  dekCache.set(userId, loading);
  // Só a chave aberta fica: conta sem cifra e falha voltam a consultar o banco na próxima vez.
  loading.then(
    (dek) => {
      if (!dek) dekCache.delete(userId);
    },
    () => dekCache.delete(userId),
  );
  return loading;
}

async function loadDek(db: D1Database, env: Env, userId: string): Promise<CryptoKey | null> {
  if (!contentCryptoEnabled(env)) {
    const state = await getCryptoState(db);
    if (state === "active") throw new ContentCryptoUnavailableError();
    const existing = await db
      .prepare("SELECT 1 FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(userId)
      .first();
    // esta conta já tinha DEK gravada (cifra já rodou pra ela alguma vez) — a KEK sumiu depois
    // (removida por engano, rotação incompleta). Nunca voltar a tratar como "conta sem cifra".
    if (existing) throw new ContentCryptoUnavailableError();
    return null;
  }

  let kek: CryptoKey;
  try {
    kek = await importKek(env.CONTENT_KEK!);
  } catch {
    throw new ContentCryptoUnavailableError(); // KEK presente mas malformada (base64/tamanho)
  }

  const existingRow = await db
    .prepare("SELECT wrapped_key FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
    .bind(userId)
    .first<{ wrapped_key: string }>();

  let wrapped: string;
  if (existingRow) {
    wrapped = existingRow.wrapped_key;
  } else {
    // os bytes crus ficam numa variável só o tempo de fechar os DOIS envelopes: o operacional
    // (AES-GCM com a KEK) e o de resgate (RSA-OAEP com a pública). Depois disto ninguém mais
    // segura a DEK em claro fora do que a própria WebCrypto guarda.
    const raw = randomBytes(32);
    const fresh = await wrapDek(raw, kek);
    const resgate = await wrapDekRescue(raw, env);
    await db
      .prepare(
        `INSERT INTO content_keys (id, user_id, scope, wrapped_key, wrapped_key_rescue, rescue_fp)
         VALUES (?1, ?2, 'server', ?3, ?4, ?5)
         ON CONFLICT (user_id, scope) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), userId, fresh, resgate?.wrapped ?? null, resgate?.fp ?? null)
      .run();
    // relê: se outra requisição venceu a corrida entre o SELECT acima e este INSERT, a linha
    // gravada é a DELA — descarto a `fresh` que gerei e uso a que está no banco de verdade.
    const after = await db
      .prepare("SELECT wrapped_key FROM content_keys WHERE user_id = ?1 AND scope = 'server'")
      .bind(userId)
      .first<{ wrapped_key: string }>();
    wrapped = after!.wrapped_key;
  }

  let dekBytes: Uint8Array;
  try {
    dekBytes = await unwrapDek(wrapped, kek);
  } catch {
    // KEK presente mas ERRADA pra esta linha (rotação incompleta) ou wrapped_key corrompida — a
    // linha continua intacta no banco (não some, não substitui em silêncio), só não decifra
    // ENQUANTO isto durar.
    throw new ContentCryptoUnavailableError();
  }
  return crypto.subtle.importKey("raw", dekBytes as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// ── SELF-TEST (passo 11 do runbook, docs/ENCRYPTION.md) ─────────────────────────────────
// Prova que a CONTENT_KEK no ar está íntegra e que o formato de campo (AAD v2) funciona, SEM
// tocar em conta de usuário nenhuma: gera uma DEK EFÊMERA (nunca gravada em `content_keys`,
// nunca cacheada em `dekCache`) e faz todo o round-trip só com ela. Chamado por
// worker/routes/adminCrypto.ts POST /selftest, entre os passos 10 (KEK no ar) e 12 (estado
// 'active' — ponto de não retorno) da sequência de cutover.
export interface CryptoSelfTestResult {
  ok: boolean;
  state: CryptoState;
  content_kek_present: boolean;
  kek_fingerprint: string | null;
  checks: {
    kek_valid: boolean;
    dek_roundtrip: boolean;
    field_roundtrip: boolean;
    aad_isolation: boolean;
    // Resgate (migrations/0045_kek_rescue.sql). `null` = não há chave de resgate configurada —
    // legítimo em dev, e o app funciona igual; em produção significa que a rede de segurança não
    // existe. `false` = existe e está ERRADA, que é pior do que não ter: toda conta nova nasceria
    // sem resgate, gritando num log que ninguém lê.
    rescue_ok: boolean | null;
  };
  rescue_fingerprint: string | null;
  error?: string;
}

/** Fingerprint da KEK pra conferência humana (passo 4 do runbook: "a cópia de recuperação
 *  guardada fora da Cloudflare é a MESMA que está no ar?"). Primeiros 8 bytes do SHA-256 da
 *  chave crua, em hex — NUNCA a chave em si, nem material suficiente pra reconstruí-la. */
async function kekFingerprint(kekB64: string): Promise<string> {
  const bytes = fromB64(kekB64);
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function runCryptoSelfTest(db: D1Database, env: Env): Promise<CryptoSelfTestResult> {
  const state = await getCryptoState(db);
  const checks = {
    kek_valid: false,
    dek_roundtrip: false,
    field_roundtrip: false,
    aad_isolation: false,
    rescue_ok: null as boolean | null,
  };

  if (!contentCryptoEnabled(env)) {
    return {
      ok: false,
      state,
      content_kek_present: false,
      kek_fingerprint: null,
      checks,
      rescue_fingerprint: null,
      error: "content_kek_missing",
    };
  }

  // 1) a KEK está presente e é válida (tamanho/base64 corretos). Exige EXATAMENTE 32 bytes —
  // não basta ser "um tamanho que o AES-GCM aceita" (128/192/256 bits todos importariam sem
  // erro): docs/ENCRYPTION.md pede 32 bytes de CSPRNG, e uma KEK de outro tamanho por engano de
  // geração (ex.: copiou hex em vez de base64, ou truncou) deve falhar aqui, não em produção.
  let kek: CryptoKey;
  try {
    const bytes = fromB64(env.CONTENT_KEK!);
    if (bytes.length !== 32) throw new Error("kek_wrong_length");
    kek = await importKek(env.CONTENT_KEK!);
    checks.kek_valid = true;
  } catch {
    return {
      ok: false,
      state,
      content_kek_present: true,
      kek_fingerprint: null,
      checks,
      rescue_fingerprint: null,
      error: "content_kek_invalid",
    };
  }

  const kek_fingerprint = await kekFingerprint(env.CONTENT_KEK!);

  // 1b) a chave de RESGATE (migrations/0045_kek_rescue.sql). Não dá pra provar round-trip aqui — a
  // privada está num cofre, e é justamente por isso que ela protege. O que dá pra provar é que a
  // pública IMPORTA, que ela FECHA um envelope, e que a impressão digital declarada no env é a
  // dela mesma. O terceiro é o que pega o erro real: uma pública trocada por engano continuaria
  // cifrando lindamente, e o resgate só falharia no dia em que fosse usado — tarde demais.
  let rescue_fingerprint: string | null = null;
  if (env.CONTENT_KEK_RESCUE_PUB || env.CONTENT_KEK_RESCUE_FP) {
    try {
      if (!env.CONTENT_KEK_RESCUE_PUB || !env.CONTENT_KEK_RESCUE_FP) throw new Error("rescue_half_configured");
      const real = await rescueFingerprint(env.CONTENT_KEK_RESCUE_PUB);
      if (real !== env.CONTENT_KEK_RESCUE_FP) throw new Error("rescue_fingerprint_mismatch");
      const provaResgate = await wrapDekRescue(randomBytes(32), env);
      if (!provaResgate) throw new Error("rescue_wrap_failed");
      rescue_fingerprint = real;
      checks.rescue_ok = true;
    } catch (e) {
      checks.rescue_ok = false;
      return {
        ok: false,
        state,
        content_kek_present: true,
        kek_fingerprint,
        checks,
        rescue_fingerprint,
        error: e instanceof Error ? e.message : "rescue_invalid",
      };
    }
  }

  try {
    // 2) embrulha/desembrulha uma DEK DESCARTÁVEL — nunca sai desta função, nunca vai pro D1.
    const original = randomBytes(32);
    const wrapped = await wrapDek(original, kek);
    const unwrapped = await unwrapDek(wrapped, kek);
    checks.dek_roundtrip = original.length === unwrapped.length && original.every((b, i) => b === unwrapped[i]);
    if (!checks.dek_roundtrip) throw new Error("dek_roundtrip_failed");

    const dek = await crypto.subtle.importKey("raw", original as BufferSource, { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt",
    ]);

    // 3) cifra/decifra um texto de teste — unicode + texto longo, round-trip EXATO.
    const longText = `autoteste da cifra — café ☕, 中文, emoji 🔒 — ${"lorem ipsum dolor sit amet ".repeat(80)}`;
    const ciphertext = await encryptFieldRaw(longText, dek, "__selftest__", "linha-a", "campo");
    const decrypted = await decryptFieldRaw(ciphertext, dek, "__selftest__", "linha-a", "campo");
    checks.field_roundtrip = decrypted === longText;
    if (!checks.field_roundtrip) throw new Error("field_roundtrip_failed");

    // 4) isolamento de AAD (garantia do formato v2, shared/fieldCrypto.ts): o MESMO ciphertext
    // não pode decifrar alegando outra linha — transplantar ciphertext entre linhas/tabelas tem
    // que falhar no GCM. Se isto passar aqui, o formato está correto no ar.
    let leaked = false;
    try {
      await decryptFieldRaw(ciphertext, dek, "__selftest__", "linha-b", "campo");
      leaked = true; // não deveria ter decifrado — a AAD não estaria isolando linha nenhuma
    } catch {
      // esperado: GCM rejeita a AAD errada
    }
    checks.aad_isolation = !leaked;
    if (leaked) throw new Error("aad_isolation_failed");
  } catch (e) {
    return {
      ok: false,
      state,
      content_kek_present: true,
      kek_fingerprint,
      checks,
      rescue_fingerprint,
      error: e instanceof Error ? e.message : "selftest_failed",
    };
  }

  return { ok: true, state, content_kek_present: true, kek_fingerprint, checks, rescue_fingerprint };
}

// ── BACKFILL DO RESGATE (migrations/0045_kek_rescue.sql) ───────────────────────────────────
// Conta nova já nasce com os dois envelopes. As que existiam antes da 0045 têm
// `wrapped_key_rescue` NULL, e é isto que fecha a lacuna.
//
// Também serve pra TROCAR a chave de resgate: a seleção pega tanto quem não tem embrulho quanto
// quem tem um fechado por uma pública ANTIGA (rescue_fp diferente do env). Trocar a chave passa a
// ser rodar isto de novo — sem migration, sem passo especial.
//
// Em lotes de propósito: poucas contas cabem numa chamada, 100 mil não. Quem chama repete até
// `remaining` chegar a zero, e o índice parcial da 0045 faz a seleção custar quase nada.

export interface RescueBackfillResult {
  ok: boolean;
  fingerprint: string | null;
  /** embrulhados nesta chamada */
  processed: number;
  /** ainda sem embrulho (ou com um de chave antiga) DEPOIS desta chamada */
  remaining: number;
  /** linhas cuja `wrapped_key` não abriu com a KEK atual — não são erro deste backfill, são um
   *  problema anterior (rotação incompleta, linha corrompida) que ele NÃO tenta esconder. */
  unreadable: number;
  error?: string;
}

export async function backfillRescueWraps(db: D1Database, env: Env, limit = 200): Promise<RescueBackfillResult> {
  const vazio = { fingerprint: null, processed: 0, remaining: 0, unreadable: 0 };
  if (!contentCryptoEnabled(env)) return { ok: false, ...vazio, error: "content_kek_missing" };
  if (!env.CONTENT_KEK_RESCUE_PUB || !env.CONTENT_KEK_RESCUE_FP) {
    return { ok: false, ...vazio, error: "rescue_key_missing" };
  }
  // mesma guarda do selftest: nunca embrulhar 110 DEKs com uma pública que não é a que o cofre
  // guarda. Um backfill com a chave errada é pior que backfill nenhum — parece feito.
  const fingerprint = await rescueFingerprint(env.CONTENT_KEK_RESCUE_PUB);
  if (fingerprint !== env.CONTENT_KEK_RESCUE_FP) {
    return { ok: false, ...vazio, fingerprint, error: "rescue_fingerprint_mismatch" };
  }

  let kek: CryptoKey;
  try {
    kek = await importKek(env.CONTENT_KEK!);
  } catch {
    return { ok: false, ...vazio, fingerprint, error: "content_kek_invalid" };
  }

  const pendentes = `wrapped_key_rescue IS NULL OR rescue_fp IS NOT ?1`;
  const lote = (
    await db
      .prepare(`SELECT id, wrapped_key FROM content_keys WHERE ${pendentes} LIMIT ?2`)
      .bind(fingerprint, limit)
      .all<{ id: string; wrapped_key: string }>()
  ).results;

  let processed = 0;
  let unreadable = 0;
  for (const linha of lote) {
    let raw: Uint8Array;
    try {
      raw = await unwrapDek(linha.wrapped_key, kek);
    } catch {
      // a KEK atual não abre esta linha. Deixa como está e CONTA — sumir com isso num catch mudo
      // seria o mesmo pecado que este projeto passou a rodada inteira consertando.
      console.error("kek_rescue_backfill_unreadable", linha.id);
      unreadable++;
      continue;
    }
    const resgate = await wrapDekRescue(raw, env);
    if (!resgate) {
      unreadable++;
      continue;
    }
    await db
      .prepare("UPDATE content_keys SET wrapped_key_rescue = ?1, rescue_fp = ?2 WHERE id = ?3")
      .bind(resgate.wrapped, resgate.fp, linha.id)
      .run();
    processed++;
  }

  const restantes = await db
    .prepare(`SELECT COUNT(*) AS n FROM content_keys WHERE ${pendentes}`)
    .bind(fingerprint)
    .first<{ n: number }>();

  return { ok: true, fingerprint, processed, remaining: restantes?.n ?? 0, unreadable };
}

/** SOMENTE PARA TESTES: reseta os caches por-isolate (KEK importada + DEKs desembrulhadas) —
 *  simula "nova isolate / novo deploy" (o cenário real de docs/ENCRYPTION.md item A: a KEK some
 *  de um deploy pra outro) sem precisar derrubar o Miniflare inteiro. Nunca chamado em código de
 *  produção; nenhuma rota importa isto. */
export function __resetCryptoCachesForTests(): void {
  dekCache.clear();
  kekCache = null;
}
