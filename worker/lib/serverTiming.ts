// worker/lib/serverTiming.ts — quanto de cada requisição foi D1, cifra e o resto (issue #47).
//
// Cada requisição da API ganha um acumulador próprio (AsyncLocalStorage, do nodejs_compat): o
// isolate atende várias ao mesmo tempo, então nada aqui pode ser variável de módulo. A resposta
// leva `Server-Timing` com tempos e a contagem de consultas, nunca SQL, tabela ou dado; uma
// amostra vai para o Workers Logs com o padrão da rota (`/api/tasks/:id`), não o caminho real.
//
// `db` é a SOMA das consultas: passa do `total` quando a rota consulta em paralelo, e fica perto
// dele quando consulta em série, que é o que interessa achar.
//
// No Workers o relógio só anda em I/O: o tempo de D1 (rede) aparece inteiro, a cifra (CPU) pode
// ler perto de zero em produção. Isso também é medida: se `decrypt` fica perto de zero, o gargalo
// é o banco.

import { AsyncLocalStorage } from "node:async_hooks";
import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../env";

type Timing = { db: number; queries: number; decrypt: number };

const store = new AsyncLocalStorage<Timing>();

/** Fração das requisições que vira linha no log. O header vai em todas. */
export const SERVER_TIMING_LOG_RATE = 0.05;

/** Soma a duração de `fn` no campo dado, se houver requisição medindo. */
export async function timed<T>(field: "db" | "decrypt", fn: () => Promise<T>, counts = 0): Promise<T> {
  const timing = store.getStore();
  if (!timing) return fn();
  const started = performance.now();
  try {
    return await fn();
  } finally {
    timing[field] += performance.now() - started;
    if (field === "db") timing.queries += counts;
  }
}

// O batch real do D1 só aceita as declarações que ele mesmo criou: o embrulho guarda a original.
const rawStatements = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
const wrappedDatabases = new WeakMap<D1Database, D1Database>();

function wrapStatement(raw: D1PreparedStatement): D1PreparedStatement {
  const wrapped = new Proxy(raw, {
    get(target, key) {
      if (key === "bind") return (...values: unknown[]) => wrapStatement(target.bind(...values));
      if (key === "first" || key === "run" || key === "all" || key === "raw") {
        const method = (target[key] as (...args: unknown[]) => Promise<unknown>).bind(target);
        return (...args: unknown[]) => timed("db", () => method(...args), 1);
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  rawStatements.set(wrapped, raw);
  return wrapped;
}

/** O mesmo D1, com cada consulta somada ao acumulador da requisição. Mesma instância por banco. */
export function instrumentD1(db: D1Database): D1Database {
  const cached = wrappedDatabases.get(db);
  if (cached) return cached;
  const wrapped = new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (query: string) => wrapStatement(target.prepare(query));
      if (key === "batch") {
        return (statements: D1PreparedStatement[]) =>
          timed(
            "db",
            () => target.batch(statements.map((statement) => rawStatements.get(statement) ?? statement)),
            statements.length,
          );
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  wrappedDatabases.set(db, wrapped);
  return wrapped;
}

const ms = (value: number) => value.toFixed(1);

export function serverTimingHeader(timing: Timing, total: number): string {
  return `db;dur=${ms(timing.db)};desc="${timing.queries} queries, summed", decrypt;dur=${ms(timing.decrypt)}, total;dur=${ms(total)}`;
}

/** Middleware da API: mede a requisição inteira e escreve `Server-Timing` na resposta. */
export function serverTiming(logRate = SERVER_TIMING_LOG_RATE, random = Math.random): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const timing: Timing = { db: 0, queries: 0, decrypt: 0 };
    const started = performance.now();
    c.env = { ...c.env, DB: instrumentD1(c.env.DB) };
    await store.run(timing, next);
    const total = performance.now() - started;
    c.header("Server-Timing", serverTimingHeader(timing, total));
    if (random() < logRate) {
      console.log(
        JSON.stringify({
          event: "perf_api",
          method: c.req.method,
          route: c.req.routePath,
          status: c.res.status,
          db: Math.round(timing.db),
          queries: timing.queries,
          decrypt: Math.round(timing.decrypt),
          total: Math.round(total),
        }),
      );
    }
  };
}
