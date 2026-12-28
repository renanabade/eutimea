// tests/helpers/d1sqlite.ts: D1 on top of Node's built-in SQLite, for tests.
//
// WHY: each query in the harness cost ~56ms, measured. It was not the SQL: it was the Miniflare round trip to the
// workerd process, once per query. Since `GET /auth/me` makes ~6 queries, a test with 10 requests paid 3.5s of
// transport alone. Multiplied by 94 test files, it was the biggest share of the slowness of even trivial changes.
//
// The same work with `node:sqlite` (built into Node 22+, no new dependency) costs ~0.002ms per query. The gain does
// not come from doing less: it comes from not crossing a process.
//
// The RISK is obvious and is what matters: a shortcut that does not behave like D1 trades slowness for a lying
// result. That is why this adapter covers only the surface the worker actually uses
// (prepare/bind/run/all/first/batch/exec and the {results, success, meta.changes} shape) and
// `tests/d1Conformance.test.ts` runs the SAME set on both and compares rows, types, change counts, error shape and
// batch atomicity. If they diverge, it goes red.
//
// Full fidelity is still one command away: `EUT_TEST_D1=miniflare` brings back the real D1 for any suite, and that
// is how the publishing gate should run.

import { createRequire } from "node:module";

// `node:sqlite` is built into Node 22+, but the Vite resolver's builtin list predates it: an `import ... from
// "node:sqlite"` turns into a lookup for a package called "sqlite" and breaks. `createRequire` asks Node for the
// module directly, bypassing the bundler. It is the shortest way out and needs no configuration that another tool
// could undo.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (caminho: string) => DatabaseSyncLike;
};

interface DatabaseSyncLike {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...p: never[]): unknown;
    all(...p: never[]): unknown[];
    run(...p: never[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    columns(): unknown[];
  };
}

type Row = Record<string, unknown>;

/** D1 answers `undefined` with an error; Node's SQLite would accept it as NULL and hide the bug. */
function checarParametros(valores: unknown[]): void {
  for (const v of valores) {
    if (v === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value");
  }
}

/**
 * Node's SQLite returns INTEGER as BigInt when it does not fit in a number; D1 returns number. SQLite has no
 * boolean either: both sides speak 0/1.
 */
function normalizar(valor: unknown): unknown {
  if (typeof valor === "bigint") {
    return valor >= BigInt(Number.MIN_SAFE_INTEGER) && valor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(valor) : valor;
  }
  return valor;
}

function normalizarLinha(linha: Row | undefined): Row | null {
  if (!linha) return null;
  const saida: Row = {};
  for (const [k, v] of Object.entries(linha)) saida[k] = normalizar(v);
  return saida;
}

/** Translates the SQLite error into the shape D1 presents (`D1_ERROR: ...`). */
function comoD1(erro: unknown): Error {
  const msg = erro instanceof Error ? erro.message : String(erro);
  return new Error(msg.startsWith("D1_") ? msg : `D1_ERROR: ${msg}`);
}

class Statement {
  constructor(
    private readonly db: DatabaseSyncLike,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  /** As in D1, `bind` returns a NEW statement: the original stays reusable. */
  bind(...valores: unknown[]): Statement {
    checarParametros(valores);
    return new Statement(this.db, this.sql, valores);
  }

  async first<T = unknown>(coluna?: string): Promise<T | null> {
    try {
      const stmt = this.db.prepare(this.sql);
      const linha = normalizarLinha(stmt.get(...(this.params as never[])) as Row | undefined);
      if (linha === null) return null;
      return (coluna === undefined ? linha : (linha[coluna] ?? null)) as T;
    } catch (e) {
      throw comoD1(e);
    }
  }

  /**
   * A single dispatch for reads and writes: D1 accepts `all()` on an INSERT and `run()` on a SELECT, and in both
   * cases returns the rows when there are any and `meta.changes` when there was a write. `node:sqlite` separates
   * the two methods, so here the shape of the statement decides.
   */
  /**
   * SYNCHRONOUS on purpose. `node:sqlite` is already synchronous; exposing a version without `await` is what lets
   * `batch` run the whole batch without yielding the event loop. See the comment on `batch`.
   */
  executarSync<T = Row>(): D1Resultado<T> {
    try {
      const stmt = this.db.prepare(this.sql);
      if (stmt.columns().length > 0) {
        const linhas = stmt.all(...(this.params as never[])) as Row[];
        return { results: linhas.map((l) => normalizarLinha(l)) as T[], success: true, meta: meta(0, 0) };
      }
      const r = stmt.run(...(this.params as never[]));
      return { results: [], success: true, meta: meta(Number(r.changes), Number(r.lastInsertRowid)) };
    } catch (e) {
      throw comoD1(e);
    }
  }

  async executar<T = Row>(): Promise<D1Resultado<T>> {
    return this.executarSync<T>();
  }
  all<T = Row>(): Promise<D1Resultado<T>> {
    return this.executar<T>();
  }
  run<T = Row>(): Promise<D1Resultado<T>> {
    return this.executar<T>();
  }

  /** Only what the worker reads. Duration is informational and is not asserted anywhere. */
  raw(): never {
    throw new Error("raw() não é usado pelo worker; não foi implementado no adaptador");
  }
}

interface Meta {
  changes: number;
  last_row_id: number;
  duration: number;
  rows_read: number;
  rows_written: number;
}
export interface D1Resultado<T = Row> {
  results: T[];
  success: true;
  meta: Meta;
}
const meta = (changes: number, lastRowId: number): Meta => ({
  changes,
  last_row_id: lastRowId,
  duration: 0,
  rows_read: 0,
  rows_written: 0,
});

export class D1SobreSqlite {
  private readonly db: DatabaseSyncLike;

  constructor() {
    this.db = new DatabaseSync(":memory:");
    // D1 enforces foreign keys; plain SQLite ships with them OFF. Without this, an FK test would pass here and fail
    // in production, exactly the kind of lie this adapter must not tell.
    this.db.exec("PRAGMA foreign_keys = ON");
  }

  prepare(sql: string): Statement {
    return new Statement(this.db, sql);
  }

  /**
   * Atomic, like D1's `batch`: a statement that fails rolls back the whole batch.
   *
   *  NO `await` between BEGIN and COMMIT, and that is the point. The previous version awaited each statement of the
   *  batch; `await` yields the event loop, and a second `batch` entered BEGIN with the first one's transaction
   *  still open. Measured: two simultaneous batches of two rows ended with 2 rows and one rejection ("cannot start
   *  a transaction within a transaction"), against 4 rows and both accepted in Miniflare, and the fast suite lost
   *  the right to serve as evidence precisely for the sync flows, which are made of concurrent writes.
   *
   *  Since `node:sqlite` is synchronous, the whole batch runs in one go: JavaScript does not interrupt the critical
   *  section, so two concurrent batches serialize on their own. The external interface stays asynchronous, like
   *  D1's. Guarded by the concurrency, isolation and rollback tests in `tests/d1Conformance.test.ts`.
   */
  batch<T = Row>(statements: Statement[]): Promise<D1Resultado<T>[]> {
    this.db.exec("BEGIN");
    try {
      const saida: D1Resultado<T>[] = [];
      for (const s of statements) saida.push(s.executarSync<T>());
      this.db.exec("COMMIT");
      return Promise.resolve(saida);
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* transaction already aborted by the error itself */
      }
      return Promise.reject(comoD1(e));
    }
  }

  /**
   * Runs a whole script INSIDE a transaction. It is what gives the fast migration path the same per-file atomicity
   * that D1's `batch()` has. It exists only here: real D1 does not accept explicit transactions, and so
   * `applyMigrations` only uses this shortcut when it exists.
   */
  async execAtomic(sql: string): Promise<void> {
    this.db.exec("BEGIN");
    try {
      this.db.exec(sql);
      this.db.exec("COMMIT");
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* transaction already aborted by the error itself */
      }
      throw comoD1(e);
    }
  }

  /**
   * Closes the SQLite file/handle. Without this, a long suite accumulates one connection per harness until the
   * process ends: invisible while everything passes, and a descriptor overflow once the suite grows. Miniflare has
   * its `dispose()`; this is its counterpart.
   */
  close(): void {
    try {
      (this.db as unknown as { close?: () => void }).close?.();
    } catch {
      /* already closed */
    }
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    try {
      this.db.exec(sql);
      return { count: sql.split(";").filter((s) => s.trim()).length, duration: 0 };
    } catch (e) {
      throw comoD1(e);
    }
  }
}
