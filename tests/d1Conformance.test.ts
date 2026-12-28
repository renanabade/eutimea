// tests/d1Conformance.test.ts: the tests' fast D1 must behave like the real D1.
//
// The harness moved to run on `node:sqlite` because each query through Miniflare cost ~56ms of transport between
// processes, not of SQL. It is a legitimate shortcut and also the kind that destroys trust in the whole suite if it
// lies in some detail.
//
// So the SAME battery runs on both engines and the results are compared. What is compared is not "it passed": it is
// the returned value, the value type, the change count, what happens on error and whether a failed batch undoes
// what it had written.
//
// If they diverge, the right thing is to fix the adapter, or, if that fails, delete the shortcut. Never loosen this
// comparison. `EUT_TEST_D1=miniflare` returns the real D1 for any suite.

import { describe, expect, it } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { D1SobreSqlite } from "./helpers/d1sqlite";

async function d1Real() {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          modules: true,
          script: "export default { fetch() { return new Response('x'); } };",
          d1Databases: { DB: ":memory:" },
        },
      ],
    }),
  );
  return (await mf.getD1Database("DB")) as any;
}

const ESQUEMA = `
CREATE TABLE pais (id TEXT PRIMARY KEY, nome TEXT NOT NULL, n INTEGER, r REAL, b BLOB, nulo TEXT);
CREATE TABLE filho (id TEXT PRIMARY KEY, pai TEXT NOT NULL REFERENCES pais(id) ON DELETE CASCADE, valor INTEGER);
CREATE UNIQUE INDEX filho_valor ON filho(valor);
`;

/** The battery: everything the worker does with D1, and the corners where an adapter usually lies. */
async function bateria(db: any) {
  const passos: Record<string, unknown> = {};
  const capturar = async (nome: string, f: () => Promise<unknown>) => {
    try {
      passos[nome] = await f();
    } catch (e) {
      passos[nome] = { ERRO: (e as Error).message };
    }
  };

  await db.exec(ESQUEMA.trim().split("\n").join("\n"));

  await capturar("insert.run", () =>
    db.prepare("INSERT INTO pais (id, nome, n, r) VALUES (?, ?, ?, ?)").bind("p1", "Um", 42, 1.5).run(),
  );
  await capturar("insert.segundo", () =>
    db.prepare("INSERT INTO pais (id, nome, n) VALUES (?, ?, ?)").bind("p2", "Dois", 7).run(),
  );

  await capturar("first.linha", () => db.prepare("SELECT * FROM pais WHERE id = ?").bind("p1").first());
  await capturar("first.coluna", () => db.prepare("SELECT nome FROM pais WHERE id = ?").bind("p1").first("nome"));
  await capturar("first.vazio", () => db.prepare("SELECT * FROM pais WHERE id = ?").bind("nao-existe").first());
  await capturar("first.colunaVazia", () => db.prepare("SELECT nome FROM pais WHERE id = ?").bind("x").first("nome"));

  await capturar("all.ordenado", () => db.prepare("SELECT id, nome, n, r, nulo FROM pais ORDER BY id").all());
  await capturar("all.vazio", () => db.prepare("SELECT * FROM pais WHERE 0").all());

  // types: large integer, real, NULL and the 0/1 standing in for boolean
  await capturar("tipos", () =>
    db.prepare("SELECT 9007199254740991 AS grande, 1.25 AS real_, NULL AS nada, 1 AS verdade, 0 AS falso").first(),
  );

  await capturar("update.changes", () => db.prepare("UPDATE pais SET nome = ? WHERE id = ?").bind("Novo", "p1").run());
  await capturar("update.semAlvo", () =>
    db.prepare("UPDATE pais SET nome = ? WHERE id = ?").bind("X", "nao-existe").run(),
  );
  await capturar("delete.changes", () => db.prepare("DELETE FROM pais WHERE id = ?").bind("p2").run());

  // errors: NOT NULL, UNIQUE and foreign key must fail on BOTH sides
  await capturar("erro.notNull", () => db.prepare("INSERT INTO pais (id, nome) VALUES (?, NULL)").bind("p3").run());
  await capturar("erro.fk", () => db.prepare("INSERT INTO filho (id, pai) VALUES (?, ?)").bind("f1", "fantasma").run());
  await capturar("insert.filho", () =>
    db.prepare("INSERT INTO filho (id, pai, valor) VALUES (?, ?, ?)").bind("f1", "p1", 1).run(),
  );
  await capturar("erro.unique", () =>
    db.prepare("INSERT INTO filho (id, pai, valor) VALUES (?, ?, ?)").bind("f2", "p1", 1).run(),
  );
  await capturar("erro.undefined", async () => db.prepare("SELECT ?").bind(undefined).first());

  // batch: result per statement, and ATOMICITY when one of them fails
  await capturar("batch.ok", () =>
    db.batch([
      db.prepare("INSERT INTO pais (id, nome) VALUES (?, ?)").bind("b1", "B1"),
      db.prepare("SELECT count(*) AS n FROM pais"),
      db.prepare("UPDATE pais SET nome = ? WHERE id = ?").bind("B1x", "b1"),
    ]),
  );
  await capturar("batch.falho", () =>
    db.batch([
      db.prepare("INSERT INTO pais (id, nome) VALUES (?, ?)").bind("b2", "B2"),
      db.prepare("INSERT INTO pais (id, nome) VALUES (?, NULL)").bind("b3"),
    ]),
  );
  // the failed batch's b2 must NOT have been left behind
  await capturar("batch.rollback", () => db.prepare("SELECT id FROM pais WHERE id IN ('b1','b2') ORDER BY id").all());

  // FK cascade, which the app uses to avoid orphans
  await capturar("cascade", async () => {
    await db.prepare("DELETE FROM pais WHERE id = ?").bind("p1").run();
    return db.prepare("SELECT count(*) AS n FROM filho").first();
  });

  return passos;
}

/**
 * `meta` brings duration and read counters that vary per run and per engine; what must match is `changes`.
 * `last_row_id` also varies (the adapter uses rowid; D1 does not always expose it).
 */
function comparavel(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(comparavel);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("meta" in o && "success" in o) {
      return {
        results: comparavel(o.results),
        success: o.success,
        changes: (o.meta as Record<string, unknown>)?.changes ?? null,
      };
    }
    if ("ERRO" in o) {
      // the exact message differs between engines; what matters is the CLASS of the error
      const m = String(o.ERRO);
      const classe = /NOT NULL/i.test(m)
        ? "NOT NULL"
        : /FOREIGN KEY/i.test(m)
          ? "FOREIGN KEY"
          : /UNIQUE/i.test(m)
            ? "UNIQUE"
            : /undefined/i.test(m)
              ? "UNDEFINED"
              : "OUTRO";
      return { ERRO: classe };
    }
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, comparavel(x)]));
  }
  return v;
}

describe("test D1 · the shortcut must behave like the real one", () => {
  it("the same battery produces the same results on Miniflare and node:sqlite", async () => {
    const real = await bateria(await d1Real());
    const rapido = await bateria(new D1SobreSqlite() as any);

    const chaves = Object.keys(real);
    expect(Object.keys(rapido)).toEqual(chaves);
    for (const k of chaves) {
      expect(comparavel(rapido[k]), `divergiu em "${k}"`).toEqual(comparavel(real[k]));
    }
  }, 180_000);

  it("types come back equal: number is number, null is null", async () => {
    const real = await bateria(await d1Real());
    const rapido = await bateria(new D1SobreSqlite() as any);
    const tiposDe = (v: any) =>
      Object.fromEntries(Object.entries(v ?? {}).map(([k, x]) => [k, x === null ? "null" : typeof x]));
    expect(tiposDe(rapido["tipos"])).toEqual(tiposDe(real["tipos"]));
    expect(tiposDe(rapido["first.linha"])).toEqual(tiposDe(real["first.linha"]));
  }, 180_000);
});

// Concurrency, isolation and rollback.
//
// The battery above runs one operation at a time, and so let a real defect through: the adapter's `batch` opened
// the transaction and then `await`ed each statement of the batch. The `await` yields the event loop, so a second
// `batch` entered `BEGIN` with the first's transaction still open. Measured, two simultaneous batches of two rows
// each:
//
//   node:sqlite → 1 accepted, 1 rejected ("cannot start a transaction within a transaction"),
//                  2 rows at the end
//   Miniflare → 2 accepted, 4 rows at the end
//
// That is a test environment defect, not a product one, but it is exactly the kind of divergence that would make
// the fast suite useless as evidence for the sync flows, which are made of concurrent writes. The reproduction
// lived only in `qa-artifacts/` (a folder ignored by Git); it lives here now.

async function bateriaConcorrente(db: any) {
  const passos: Record<string, unknown> = {};
  await db.exec("CREATE TABLE lote (id TEXT PRIMARY KEY, n INTEGER);");

  const lote = (a: string, b: string) =>
    db.batch([
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 1)").bind(a),
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 2)").bind(b),
    ]);

  // two batches fired together: both must get in whole
  const dois = await Promise.allSettled([lote("a", "b"), lote("c", "d")]);
  passos["dois lotes simultâneos"] = dois.map((r) => r.status);
  passos["linhas depois deles"] = (await db.prepare("SELECT id FROM lote ORDER BY id").all()).results;

  // a batch failing midway cannot take the neighboring batch with it
  const misto = await Promise.allSettled([
    lote("e", "f"),
    db.batch([
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 1)").bind("g"),
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 2)").bind("e"), // collides: PRIMARY KEY
    ]),
    lote("h", "i"),
  ]);
  passos["lote do meio falha"] = misto.map((r) => r.status);
  // 'g' must not be left, and the neighboring batches must not have been undone
  passos["linhas no fim"] = (await db.prepare("SELECT id FROM lote ORDER BY id").all()).results;

  // a simple write competing with a batch still counts
  await Promise.all([db.prepare("INSERT INTO lote (id, n) VALUES ('j', 9)").run(), lote("k", "l")]);
  passos["solta + lote"] = await db.prepare("SELECT count(*) AS n FROM lote").first();

  return passos;
}

describe("test D1 · concurrency, isolation and rollback", () => {
  it("two simultaneous batches behave the same on both engines", async () => {
    const real = await bateriaConcorrente(await d1Real());
    const rapido = await bateriaConcorrente(new D1SobreSqlite() as any);
    for (const k of Object.keys(real)) {
      expect(rapido[k], `divergiu em "${k}"`).toEqual(real[k]);
    }
  }, 180_000);
});

// Harness shutdown.
//
// This case exists because of a defect only the REAL D1 showed, which took down 99 test files with the tests
// passing and teardown failing: Miniflare's `db` is a stub for the workerd process, and after `mf.dispose()` it is
// POISONED. Touching any property of it, including asking whether a `close` exists, throws. One version of the
// harness `dispose` did `await mf.dispose()` and only then `db.close?.()`.
//
// The fast engine never gets close to this: it has no stub. It is the kind of divergence that justifies the real D1
// gate existing.

describe("harness · shutting down must not blow up", () => {
  it("the Miniflare stub is poisoned after dispose: touching it throws", async () => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            modules: true,
            script: "export default { fetch() { return new Response('x'); } };",
            d1Databases: { DB: ":memory:" },
          },
        ],
      }),
    );
    const db = (await mf.getD1Database("DB")) as any;
    await db.exec("CREATE TABLE t (a INT);");
    await mf.dispose();

    // not paranoia: it is the behavior that took down the 99 files
    expect(() => db.close?.()).toThrow(/poisoned/i);
  }, 60_000);

  it("the local adapter closes without complaint, and closing twice does not break", () => {
    const db = new D1SobreSqlite();
    db.close();
    expect(() => db.close()).not.toThrow();
  });

  it("disposing the real harness finishes cleanly on the engine in use", async () => {
    // runs under BOTH gates: `npm test` covers SQLite, `npm run test:d1` covers Miniflare. It is the same test;
    // what changes is who answers underneath.
    const { makeHarness } = await import("./helpers/worker");
    const h = await makeHarness();
    await expect(h.dispose()).resolves.toBeUndefined();
  }, 120_000);
});
