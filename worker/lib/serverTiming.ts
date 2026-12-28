// worker/lib/serverTiming.ts: how much of each request was D1, encryption and the rest (issue #47).
//
// Each API request gets its own accumulator (AsyncLocalStorage, from nodejs_compat): the isolate serves several at
// once, so nothing here can be a module variable. The response carries `Server-Timing` with times and the query
// count, never SQL, table or data; a sample goes to Workers Logs with the route pattern (`/api/tasks/:id`), not the
// real path.
//
// `db` is the SUM of the queries: it exceeds `total` when the route queries in parallel, and stays close to it when
// it queries serially, which is what we want to find.
//
// In Workers the clock only advances on I/O: D1 time (network) shows up in full, encryption (CPU) may read close to
// zero in production. That is also a measurement: if `decrypt` stays near zero, the bottleneck is the database.

import { AsyncLocalStorage } from "node:async_hooks";
import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../env";

type Timing = { db: number; queries: number; decrypt: number };

const store = new AsyncLocalStorage<Timing>();

/** Fraction of requests that become a log line. The header goes on all of them. */
export const SERVER_TIMING_LOG_RATE = 0.05;

/** Adds the duration of `fn` to the given field, if there is a request being measured. */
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

// The real D1 batch only accepts statements it created itself: the wrapper keeps the original.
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

/** The same D1, with each query added to the request accumulator. Same instance per database. */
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

/** API middleware: measures the whole request and writes `Server-Timing` on the response. */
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
