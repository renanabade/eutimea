// tests/helpers/d1sqlite.ts — D1 sobre o SQLite embutido do Node, para os testes.
//
// POR QUE: cada query do harness custava ~56ms, medidos. Não era o SQL: era o ida e volta do
// Miniflare até o processo workerd, uma vez por query. Como `GET /auth/me` faz ~6 queries, um
// teste com 10 requisições pagava 3,5s só de transporte. Multiplicado por 94 arquivos de teste,
// era a maior parcela de "qualquer besteirinha demora".
//
// O mesmo trabalho com `node:sqlite` (embutido no Node 22+, sem dependência nova) custa ~0,002ms
// por query. O ganho não vem de fazer menos: vem de não atravessar um processo.
//
// O RISCO é óbvio e é o que importa: um atalho que não se comporta como D1 troca lentidão por
// resultado mentiroso. Por isso este adaptador cobre só a superfície que o worker usa de verdade
// (prepare/bind/run/all/first/batch/exec e a forma {results, success, meta.changes}) e
// `tests/d1Conformance.test.ts` roda a MESMA bateria nos dois e compara — linhas, tipos, contagem
// de mudanças, forma do erro e atomicidade do batch. Divergiu, fica vermelho.
//
// A fidelidade total continua a um comando de distância: `EUT_TEST_D1=miniflare` devolve o D1 real
// para qualquer suíte, e é assim que o gate de publicação deve rodar.

import { createRequire } from "node:module";

// `node:sqlite` é embutido no Node 22+, mas a lista de builtins do resolver do Vite é anterior a
// ele: um `import ... from "node:sqlite"` vira uma busca por um pacote chamado "sqlite" e quebra.
// `createRequire` pede o módulo ao Node diretamente, sem passar pelo bundler — é a saída mais curta
// e não exige configuração que outra ferramenta possa desfazer.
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

/** D1 responde a `undefined` com erro; o SQLite do Node aceitaria como NULL e esconderia o bug. */
function checarParametros(valores: unknown[]): void {
  for (const v of valores) {
    if (v === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value");
  }
}

/** O SQLite do Node devolve INTEGER como BigInt quando não cabe em number; D1 devolve number.
 *  Também não existe boolean em SQLite: os dois lados falam 0/1. */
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

/** Traduz o erro do SQLite para a forma que o D1 apresenta (`D1_ERROR: ...`). */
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

  /** Como no D1, `bind` devolve um statement NOVO — o original continua reutilizável. */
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

  /** Um despacho só para leitura e escrita: o D1 aceita `all()` num INSERT e `run()` num SELECT,
   *  e em ambos os casos devolve as linhas quando existem e `meta.changes` quando houve escrita.
   *  O `node:sqlite` separa os dois métodos, então quem decide aqui é a forma do statement. */
  /** SÍNCRONO de propósito. O `node:sqlite` já é síncrono; expor uma versão sem `await` é o que
   *  permite ao `batch` rodar o lote inteiro sem ceder o event loop — ver o comentário de `batch`. */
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

  /** Só o que o worker lê. Duração é informativa e não é asseverada em lugar nenhum. */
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
    // O D1 aplica chaves estrangeiras; o SQLite puro vem com elas DESLIGADAS. Sem isto, um teste
    // de FK passaria aqui e falharia em produção — exatamente o tipo de mentira que este
    // adaptador não pode contar.
    this.db.exec("PRAGMA foreign_keys = ON");
  }

  prepare(sql: string): Statement {
    return new Statement(this.db, sql);
  }

  /** Atômico, como o `batch` do D1: uma instrução que falha desfaz o lote inteiro.
   *
   *  NENHUM `await` entre o BEGIN e o COMMIT, e isso é o ponto. A versão anterior dava `await` a
   *  cada instrução do lote; `await` cede o event loop, e um segundo `batch` entrava no BEGIN com a
   *  transação do primeiro ainda aberta. Medido: dois lotes simultâneos de duas linhas terminavam
   *  com 2 linhas e uma rejeição ("cannot start a transaction within a transaction"), contra 4
   *  linhas e duas aceitas no Miniflare — e a suíte rápida perdia o direito de servir de evidência
   *  justamente para os fluxos de sincronização, que são feitos de escrita concorrente.
   *
   *  Como o `node:sqlite` é síncrono, o lote inteiro roda numa tacada só: o JavaScript não
   *  interrompe a seção crítica, então dois lotes concorrentes se serializam sozinhos. A interface
   *  externa continua assíncrona, como a do D1. Guardado por
   *  `tests/d1Conformance.test.ts` › "concorrência, isolamento e rollback". */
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
        /* transação já abortada pelo próprio erro */
      }
      return Promise.reject(comoD1(e));
    }
  }

  /** Roda um script inteiro DENTRO de uma transação — é o que dá ao caminho rápido das migrations
   *  a mesma atomicidade por arquivo que o `batch()` do D1 tem. Existe só aqui: o D1 de verdade não
   *  aceita transação explícita, e por isso `applyMigrations` só usa este atalho quando ele existe. */
  async execAtomic(sql: string): Promise<void> {
    this.db.exec("BEGIN");
    try {
      this.db.exec(sql);
      this.db.exec("COMMIT");
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* transação já abortada pelo próprio erro */
      }
      throw comoD1(e);
    }
  }

  /** Fecha o arquivo/handle do SQLite. Sem isto, uma suíte longa acumula uma conexão por harness
   *  até o processo terminar — invisível enquanto tudo passa, e um estouro de descritores quando a
   *  suíte cresce. O Miniflare tem o seu `dispose()`; este é o par dele. */
  close(): void {
    try {
      (this.db as unknown as { close?: () => void }).close?.();
    } catch {
      /* já fechado */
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
