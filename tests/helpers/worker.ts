// tests/helpers/worker.ts — harness de ROTA para os testes de contrato (§9).
//
// Sobe um D1 real e efêmero (Miniflare/workerd, em memória) por arquivo de teste, aplica as
// migrations do repo (a MESMA cadeia que o wrangler roda) e serve o Worker Hono via app.fetch.
// Cada teste fala HTTP de verdade — cookie de sessão incluso — então o que se afirma é o
// comportamento real das rotas (middleware de auth + sourceAccess + queries), não um mock.

import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import path from "node:path";
import { randomUUID, webcrypto } from "node:crypto";
import app from "../../worker/index";
import { hashToken } from "../../worker/auth/session";
import { D1SobreSqlite } from "./d1sqlite";

// O worker usa `crypto.randomUUID()` como global (existe no workerd em produção). No Node do
// vitest o bare `crypto` pode não estar exposto — garantimos aqui, sem tocar o código do worker.
if (!(globalThis as { crypto?: unknown }).crypto) {
  (globalThis as { crypto?: unknown }).crypto = webcrypto;
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function loadStatements(file: string): string[] {
  return parseMigrationSql(readFileSync(file, "utf8"));
}

/** Separa SQL fora de aspas/comentários, preservando os statements internos de CREATE TRIGGER. */
export function parseMigrationSql(raw: string): string[] {
  const statements: string[] = [];
  let out = "";
  let quote = "";
  let prefix: string[] = [];
  let trigger = false;
  let triggerBody = false;
  let bodyStatementStart = false;
  const finish = () => {
    if (out.trim()) statements.push(out.trim());
    out = "";
    prefix = [];
    trigger = triggerBody = bodyStatementStart = false;
  };

  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    const n = raw[i + 1];
    if (quote) {
      out += c;
      if (c === quote) {
        if (n === quote && quote !== "]") {
          out += n;
          i++;
        } else quote = "";
      }
      continue;
    }
    if (c === "-" && n === "-") {
      while (i < raw.length && raw[i] !== "\n" && raw[i] !== "\r") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && n === "*") {
      const end = raw.indexOf("*/", i + 2);
      i = end < 0 ? raw.length : end + 1;
      out += " "; // CREATE/**/TABLE continua sendo dois tokens.
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      quote = c === "[" ? "]" : c;
      bodyStatementStart = false;
      out += c;
      continue;
    }
    if (/[a-z_]/i.test(c)) {
      const start = i;
      while (i + 1 < raw.length && /[a-z0-9_$]/i.test(raw[i + 1]!)) i++;
      const token = raw.slice(start, i + 1);
      const word = token.toUpperCase();
      if (prefix.length < 3) {
        prefix.push(word);
        trigger =
          prefix[0] === "CREATE" &&
          (prefix[1] === "TRIGGER" || ((prefix[1] === "TEMP" || prefix[1] === "TEMPORARY") && prefix[2] === "TRIGGER"));
      }
      if (triggerBody) {
        // CASE...END (inclusive aninhado) fica dentro de uma instrução. Só END depois
        // do BEGIN ou de um `;` interno fecha o trigger; `SET end = ...` também é seguro.
        if (bodyStatementStart && word === "END") triggerBody = false;
        bodyStatementStart = false;
      } else if (trigger && word === "BEGIN") {
        triggerBody = bodyStatementStart = true;
      }
      out += token;
      continue;
    }
    if (c === ";") {
      if (triggerBody) {
        out += c;
        bodyStatementStart = true;
      } else finish();
      continue;
    }
    if (!/\s/.test(c)) bodyStatementStart = false;
    out += c;
  }
  finish();
  return statements;
}

/** Achata um statement para UMA linha, respeitando literais.
 *
 *  O `exec()` do D1 quer um statement por linha, e é por isso que ele é ~20× mais rápido que
 *  `batch()` aqui: o custo do batch é uma ida e volta por statement através da API, não a execução
 *  do SQL. Só que achatar com um `replace(/\s+/g, " ")` ingênuo APAGA quebra de linha dentro de
 *  string — medido: a nota demo do Scott perdia os parágrafos do corpo, e o banco ficava diferente
 *  sem ninguém notar. Então o achatamento anda pelo texto e só mexe fora de aspas/colchetes.
 *
 *  Devolve `null` quando o literal contém quebra de linha de verdade: aí não dá para pôr numa linha
 *  só sem mudar o dado, e esse statement volta pelo caminho lento. */
export function flattenStatement(sql: string): string | null {
  let out = "";
  let quote = "";
  let espaco = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (quote) {
      if (c === "\n" || c === "\r") return null; // literal multilinha: não achata
      out += c;
      if (c === quote) {
        const n = sql[i + 1];
        if (n === quote && quote !== "]") {
          out += n;
          i++;
        } else quote = "";
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      quote = c === "[" ? "]" : c;
      out += c;
      espaco = false;
      continue;
    }
    if (/\s/.test(c)) {
      if (!espaco && out) {
        out += " ";
        espaco = true;
      }
      continue;
    }
    espaco = false;
    out += c;
  }
  return out.trim() || null;
}

/** As migrations do repo no intervalo pedido, na ordem em que o wrangler as roda. */
function migrationFiles({ after = -Infinity, through = Infinity }: MigrationRange = {}) {
  const migDir = path.join(ROOT, "migrations");
  return readdirSync(migDir)
    .flatMap((file) => {
      const prefix = /^(\d+).*\.sql$/.exec(file);
      return prefix ? [{ file: path.join(migDir, file), version: Number(prefix[1]) }] : [];
    })
    .filter(({ version }) => version > after && version <= through)
    .sort((a, b) => a.version - b.version || a.file.localeCompare(b.file));
}

export interface MigrationRange {
  after?: number;
  through?: number;
}

/** A cadeia real: um `batch()` por ARQUIVO, exatamente como o wrangler aplica.
 *  É a referência de verdade — lenta, e usada como tal em `tests/migrationsHarness.test.ts`. */
export async function applyMigrationsChain(
  db: Pick<D1Database, "prepare" | "batch">,
  range: MigrationRange = {},
): Promise<void> {
  for (const { file } of migrationFiles(range)) {
    const statements = loadStatements(file);
    if (statements.length) await db.batch(statements.map((sql) => db.prepare(sql)));
  }
}

/** Aplica um intervalo: `after` é exclusivo e `through` inclusivo; sem limites aplica todas.
 *
 *  Caminho rápido, porque isto roda em 94 arquivos de teste e era o item mais caro do repo: a
 *  cadeia real custava ~5,1s por harness contra ~0,25s aqui. O custo NÃO era executar o SQL — era
 *  uma ida e volta por statement através da API do `batch()`; o `exec()` manda o arquivo inteiro
 *  de uma vez, exigindo em troca um statement por linha.
 *
 *  DUAS coisas precisam sobreviver ao atalho, e as duas quebraram antes de ficarem certas:
 *
 *  1. O CONTEÚDO. Achatar com `replace(/\s+/g," ")` apaga quebra de linha dentro de string — a
 *     nota demo do Scott perdia os parágrafos. Por isso `flattenStatement` respeita literais e
 *     devolve `null` quando não dá para achatar; esse statement volta pelo `batch()`, no seu lugar
 *     na fila.
 *
 *  2. A ATOMICIDADE POR ARQUIVO. O `batch()` do D1 desfaz o lote inteiro quando uma instrução
 *     falha, e `tests/financeSyncMigration.test.ts` depende disso: ele exige que uma 0054 pela
 *     metade não deixe DDL, relógio nem bootstrap para trás. Um `exec()` solto commita statement a
 *     statement e quebrava esse contrato em silêncio. Então o atalho só é usado quando o banco
 *     oferece `execAtomic` (o adaptador de teste), e o agrupamento é POR ARQUIVO, que é a mesma
 *     fronteira de atomicidade que a cadeia real tem. Sem `execAtomic` — o D1 de verdade, que não
 *     aceita transação explícita — cai na cadeia. */
export async function applyMigrations(
  db: Pick<D1Database, "prepare" | "batch">,
  range: MigrationRange = {},
): Promise<void> {
  const atomico = (db as Partial<{ execAtomic: (sql: string) => Promise<void> }>).execAtomic;
  if (typeof atomico !== "function") return applyMigrationsChain(db, range);

  for (const { file } of migrationFiles(range)) {
    const statements = loadStatements(file);
    if (!statements.length) continue;
    const achatados = statements.map(flattenStatement);
    if (achatados.every((s): s is string => s !== null)) {
      await atomico.call(db, achatados.join(";\n") + ";");
    } else {
      // arquivo com literal multilinha: vai inteiro pelo batch, que também é atômico
      await db.batch(statements.map((sql) => db.prepare(sql)));
    }
  }
}

export interface ApiResult<T = any> {
  status: number;
  json: T;
  headers: Headers;
}

export interface TestUser {
  id: string;
  token: string;
}

export interface Harness {
  db: D1Database;
  dispose(): Promise<void>;
  /** Chama uma rota da API com (ou sem) sessão. `token=null` = anônimo. Path começa em "/api".
   *  `headers` extra (ex.: segredo de admin) são opcionais — a maioria das chamadas não precisa. */
  request<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>>;
  /** Variante para integrações que validam bytes crus (por exemplo, assinatura de webhook). */
  requestRaw<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body: string,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>>;
  requestForm<T = any>(token: string | null, apiPath: string, form: FormData): Promise<ApiResult<T>>;
  /** Igual a `request`, mas com um ENV DIFERENTE (mesclado por cima do env base do harness) —
   *  simula um deploy onde um segredo mudou ou sumiu (ex.: CONTENT_KEK removida) SEM precisar
   *  subir outro Miniflare/D1: o banco continua sendo o MESMO `db`, só o que o Worker "enxerga"
   *  no `env` desta chamada é diferente. Usado pelos testes de docs/ENCRYPTION.md, item A (a KEK
   *  desaparece depois de já ter cifrado — cenário que só faz sentido contra o MESMO dado). */
  requestWithEnv<T = any>(
    envOverrides: Record<string, unknown>,
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>>;
  /** Cria um usuário + sessão viva e devolve { id, token }.
   *  Nasce com o e-mail CONFIRMADO, que é o estado da conta normal depois do cadastro — assim os
   *  testes das outras features não precisam saber que o gate de verificação existe. Quem testa o
   *  próprio gate pede `{ emailVerified: false }` de propósito (tests/emailVerificado.test.ts). */
  createUser(name?: string, opts?: { emailVerified?: boolean; timeZone?: string | null }): Promise<TestUser>;
  /** Marca como confirmado o e-mail de quem acabou de passar por `POST /api/auth/register`.
   *  Desde 2026-09-03 o cadastro por senha NÃO abre sessão: devolve `verification_required` e manda
   *  um código de seis dígitos por e-mail; `POST /api/auth/login` responde 403 até ele ser
   *  consumido. Quem testa esse gate faz o caminho inteiro pelo código de verdade
   *  (tests/emailVerificado.test.ts). Para os outros testes a confirmação é PRECONDIÇÃO, não
   *  assunto — este atalho põe a conta no mesmo estado em que uma pessoa real chega ao login,
   *  pelo mesmo motivo que `createUser` já nasce confirmada. */
  confirmSignup(email: string): Promise<void>;
}

/** `envOverrides` liga opcionais do worker/env.ts que não têm valor no dev/test por padrão (ex.:
 *  CONTENT_KEK, docs/ENCRYPTION.md) — sem isso, todo teste rodaria só no caminho degradado
 *  (cifra desligada), que é só METADE do contrato que este harness precisa provar. */
export async function makeHarness(
  envOverrides: Record<string, unknown> = {},
  options: { migrationThrough?: number } = {},
): Promise<Harness> {
  // O D1 do Miniflare vive num processo separado (workerd) e cada query paga o ida e volta:
  // ~56ms medidos, contra ~0,002ms no SQLite em processo. Como `GET /auth/me` faz ~6 queries, era
  // o transporte — não o SQL — que fazia a suíte arrastar. O adaptador cobre a superfície que o
  // worker usa e `tests/d1Conformance.test.ts` prova que ele responde igual ao D1 de verdade.
  // `EUT_TEST_D1=miniflare` devolve o D1 real (`npm run test:d1`; o CI roda a suíte assim toda semana).
  const usarMiniflare = process.env.EUT_TEST_D1 === "miniflare";
  const mf = usarMiniflare
    ? new Miniflare(
        convertV4MiniflareOptions({
          workers: [
            {
              modules: true,
              script: "export default { fetch() { return new Response('x'); } };",
              d1Databases: { DB: ":memory:" },
            },
          ],
        }),
      )
    : null;
  const db = (mf ? await mf.getD1Database("DB") : new D1SobreSqlite()) as unknown as D1Database;

  await applyMigrations(db, { through: options.migrationThrough });

  const env = {
    DB: db,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    SESSION_SECRET: "test-secret",
    APP_ENV: "test",
    MOD_EMAIL: "dono@interno.test",
    ...envOverrides,
  } as unknown as Parameters<typeof app.fetch>[1];
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

  async function requestAgainst<T = any>(
    envForCall: unknown,
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { "content-type": "application/json", ...extraHeaders };
    if (token) headers["cookie"] = `eut_session=${token}`;
    const req = new Request("http://test" + apiPath, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const res = await app.fetch(req, envForCall as Parameters<typeof app.fetch>[1], ctx);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json: json as T, headers: res.headers };
  }

  async function request<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    return requestAgainst<T>(env, token, method, apiPath, body, headers);
  }

  async function requestRaw<T = any>(
    token: string | null,
    method: string,
    apiPath: string,
    body: string,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    const requestHeaders: Record<string, string> = { "content-type": "application/json", ...headers };
    if (token) requestHeaders.cookie = `eut_session=${token}`;
    const req = new Request("http://test" + apiPath, { method, headers: requestHeaders, body });
    const res = await app.fetch(req, env as Parameters<typeof app.fetch>[1], ctx);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json: json as T, headers: res.headers };
  }

  async function requestForm<T = any>(token: string | null, apiPath: string, form: FormData): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { origin: "http://test" };
    if (token) headers.cookie = `eut_session=${token}`;
    const res = await app.fetch(
      new Request("http://test" + apiPath, { method: "POST", headers, body: form }),
      env,
      ctx,
    );
    const body = await res.text();
    let json: unknown = null;
    try {
      json = body ? JSON.parse(body) : null;
    } catch {
      json = body;
    }
    return { status: res.status, json: json as T, headers: res.headers };
  }

  async function requestWithEnv<T = any>(
    envOverrides: Record<string, unknown>,
    token: string | null,
    method: string,
    apiPath: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResult<T>> {
    return requestAgainst<T>({ ...env, ...envOverrides }, token, method, apiPath, body, headers);
  }

  let seq = 0;
  async function createUser(
    name?: string,
    opts?: { emailVerified?: boolean; timeZone?: string | null },
  ): Promise<TestUser> {
    seq++;
    const id = `u${seq}-${randomUUID().slice(0, 8)}`;
    const token = `sess-${randomUUID().replace(/-/g, "")}`;
    // O fuso vem preenchido por padrão porque em PRODUÇÃO ele sempre vem: o cadastro manda o
    // fuso do navegador (LoginPage.tsx → worker/routes/auth.ts). Uma fixture sem fuso criava uma
    // conta que não existe lá fora e escondia os caminhos que dependem dele. Quem quer testar a
    // conta legada sem fuso pede explicitamente `{ timeZone: null }`.
    await db
      .prepare(
        `INSERT INTO users (id, display_name, time_zone, email_verified_at)
         VALUES (?1, ?2, ?3, ${opts?.emailVerified === false ? "NULL" : "datetime('now')"})`,
      )
      .bind(id, name ?? `User ${seq}`, opts?.timeZone === undefined ? "America/Sao_Paulo" : opts.timeZone)
      .run();
    const expires = new Date(Date.now() + 86_400_000).toISOString();
    // O D1 guarda o HASH do token (worker/auth/session.ts); o cookie leva o token cru.
    // O helper espelha isso — senão resolveUserId hasheia e não acha a sessão (401).
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
      .bind(await hashToken(token), id, expires)
      .run();
    return { id, token };
  }

  async function confirmSignup(email: string): Promise<void> {
    const norm = email.trim().toLowerCase();
    const res = await db
      .prepare(
        `UPDATE users SET email_verified_at = datetime('now')
          WHERE id = (SELECT user_id FROM auth_identities
                       WHERE provider = 'password' AND provider_uid = ?1)`,
      )
      .bind(norm)
      .run();
    // Falhar ALTO: e-mail errado aqui deixaria o teste seguinte tomar 403 e parecer bug de produto.
    if (res.meta.changes !== 1) throw new Error(`confirmSignup: nenhuma conta com o e-mail ${norm}`);
  }

  // Fecha o handle que É NOSSO. O `db` do Miniflare é um stub para o processo workerd: depois de
  // `mf.dispose()` ele fica ENVENENADO e tocar em qualquer propriedade dele — inclusive perguntar
  // se existe um `close` — lança "Attempted to use poisoned stub". A primeira versão disto fazia
  // exatamente isso e derrubou 99 arquivos de teste no D1 real, com os testes passando e o teardown
  // falhando. Por isso a referência ao adaptador é guardada ANTES, e só ela é fechada.
  const adaptadorLocal = mf ? null : (db as unknown as { close(): void });
  // Idempotente: alguns arquivos fecham no `afterEach` E no `afterAll`, e o stub do Miniflare já
  // destruído lança ao ser tocado de novo.
  let jaFechado = false;
  const dispose = async () => {
    if (jaFechado) return;
    jaFechado = true;
    adaptadorLocal?.close();
    await mf?.dispose();
  };
  return { db, dispose, request, requestRaw, requestForm, requestWithEnv, createUser, confirmSignup };
}

/** Inspect persisted signup state without exposing pending identities through the public API. */
export async function registeredUser(h: Pick<Harness, "db">, email: string) {
  const user = await h.db
    .prepare(
      "SELECT u.*, a.email FROM users u JOIN auth_identities a ON a.user_id=u.id WHERE a.provider='password' AND a.provider_uid=?1",
    )
    .bind(email.trim().toLowerCase())
    .first<{ id: string; email: string; theme: string; created_at: string }>();
  if (!user) throw new Error("synthetic signup missing");
  return user;
}
