// tests/d1Conformance.test.ts — o D1 rápido dos testes tem que se comportar como o D1 de verdade.
//
// O harness passou a rodar sobre `node:sqlite` porque cada query pelo Miniflare custava ~56ms de
// transporte entre processos — não de SQL. É um atalho legítimo e é também o tipo de atalho que
// destrói a confiança na suíte inteira se ele mentir em algum detalhe.
//
// Então a MESMA bateria roda nos dois motores e os resultados são comparados. O que se compara não
// é "passou": é o valor devolvido, o tipo do valor, a contagem de mudanças, o que acontece quando
// dá erro e se um lote falho desfaz o que já tinha gravado.
//
// Se divergir, o certo é consertar o adaptador — ou, se não der, apagar o atalho. Nunca afrouxar
// esta comparação. `EUT_TEST_D1=miniflare` devolve o D1 real para qualquer suíte.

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

/** A bateria: tudo que o worker faz com o D1, e os cantos onde um adaptador costuma mentir. */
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

  // tipos: inteiro grande, real, NULL e o 0/1 que faz as vezes de booleano
  await capturar("tipos", () =>
    db.prepare("SELECT 9007199254740991 AS grande, 1.25 AS real_, NULL AS nada, 1 AS verdade, 0 AS falso").first(),
  );

  await capturar("update.changes", () => db.prepare("UPDATE pais SET nome = ? WHERE id = ?").bind("Novo", "p1").run());
  await capturar("update.semAlvo", () =>
    db.prepare("UPDATE pais SET nome = ? WHERE id = ?").bind("X", "nao-existe").run(),
  );
  await capturar("delete.changes", () => db.prepare("DELETE FROM pais WHERE id = ?").bind("p2").run());

  // erros: NOT NULL, UNIQUE e chave estrangeira precisam falhar dos DOIS lados
  await capturar("erro.notNull", () => db.prepare("INSERT INTO pais (id, nome) VALUES (?, NULL)").bind("p3").run());
  await capturar("erro.fk", () => db.prepare("INSERT INTO filho (id, pai) VALUES (?, ?)").bind("f1", "fantasma").run());
  await capturar("insert.filho", () =>
    db.prepare("INSERT INTO filho (id, pai, valor) VALUES (?, ?, ?)").bind("f1", "p1", 1).run(),
  );
  await capturar("erro.unique", () =>
    db.prepare("INSERT INTO filho (id, pai, valor) VALUES (?, ?, ?)").bind("f2", "p1", 1).run(),
  );
  await capturar("erro.undefined", async () => db.prepare("SELECT ?").bind(undefined).first());

  // batch: resultado por statement, e ATOMICIDADE quando um deles falha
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
  // o b2 do lote falho NÃO pode ter sobrado
  await capturar("batch.rollback", () => db.prepare("SELECT id FROM pais WHERE id IN ('b1','b2') ORDER BY id").all());

  // cascade de FK, que é o que o app usa para não deixar órfão
  await capturar("cascade", async () => {
    await db.prepare("DELETE FROM pais WHERE id = ?").bind("p1").run();
    return db.prepare("SELECT count(*) AS n FROM filho").first();
  });

  return passos;
}

/** `meta` traz duração e contadores de leitura que variam por execução e por motor; o que precisa
 *  bater é `changes`. `last_row_id` também varia (o adaptador usa rowid; o D1 nem sempre expõe). */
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
      // a mensagem exata difere entre motores; o que importa é a CLASSE do erro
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

describe("D1 dos testes · o atalho tem que se comportar como o real", () => {
  it("a mesma bateria produz os mesmos resultados no Miniflare e no node:sqlite", async () => {
    const real = await bateria(await d1Real());
    const rapido = await bateria(new D1SobreSqlite() as any);

    const chaves = Object.keys(real);
    expect(Object.keys(rapido)).toEqual(chaves);
    for (const k of chaves) {
      expect(comparavel(rapido[k]), `divergiu em "${k}"`).toEqual(comparavel(real[k]));
    }
  }, 180_000);

  it("os tipos voltam iguais — número é número, nulo é nulo", async () => {
    const real = await bateria(await d1Real());
    const rapido = await bateria(new D1SobreSqlite() as any);
    const tiposDe = (v: any) =>
      Object.fromEntries(Object.entries(v ?? {}).map(([k, x]) => [k, x === null ? "null" : typeof x]));
    expect(tiposDe(rapido["tipos"])).toEqual(tiposDe(real["tipos"]));
    expect(tiposDe(rapido["first.linha"])).toEqual(tiposDe(real["first.linha"]));
  }, 180_000);
});

// ─────────────────────────────────────────────────────────────────────────────
// Concorrência, isolamento e rollback.
//
// A bateria acima roda uma operação por vez, e por isso deixou passar um defeito real: o `batch`
// do adaptador abria a transação e então dava `await` a cada instrução do lote. O `await` cede o
// event loop, então um segundo `batch` entrava no `BEGIN` com a transação do primeiro ainda
// aberta. Medido, dois lotes simultâneos de duas linhas cada:
//
//   node:sqlite  → 1 aceito, 1 rejeitado ("cannot start a transaction within a transaction"),
//                  2 linhas no fim
//   Miniflare    → 2 aceitos, 4 linhas no fim
//
// Isso é defeito do ambiente de testes, não do produto — mas é exatamente o tipo de divergência que
// tornaria a suíte rápida inútil como evidência para os fluxos de sincronização, que são feitos de
// escrita concorrente. A reprodução vivia só em `qa-artifacts/` (pasta ignorada pelo Git); mora
// aqui agora.
// ─────────────────────────────────────────────────────────────────────────────

async function bateriaConcorrente(db: any) {
  const passos: Record<string, unknown> = {};
  await db.exec("CREATE TABLE lote (id TEXT PRIMARY KEY, n INTEGER);");

  const lote = (a: string, b: string) =>
    db.batch([
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 1)").bind(a),
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 2)").bind(b),
    ]);

  // dois lotes disparados juntos: os dois têm que entrar inteiros
  const dois = await Promise.allSettled([lote("a", "b"), lote("c", "d")]);
  passos["dois lotes simultâneos"] = dois.map((r) => r.status);
  passos["linhas depois deles"] = (await db.prepare("SELECT id FROM lote ORDER BY id").all()).results;

  // um lote que falha no meio não pode levar o lote vizinho junto
  const misto = await Promise.allSettled([
    lote("e", "f"),
    db.batch([
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 1)").bind("g"),
      db.prepare("INSERT INTO lote (id, n) VALUES (?, 2)").bind("e"), // colide: PRIMARY KEY
    ]),
    lote("h", "i"),
  ]);
  passos["lote do meio falha"] = misto.map((r) => r.status);
  // 'g' não pode ter sobrado, e os lotes vizinhos não podem ter sido desfeitos
  passos["linhas no fim"] = (await db.prepare("SELECT id FROM lote ORDER BY id").all()).results;

  // escrita simples concorrendo com um lote continua valendo
  await Promise.all([db.prepare("INSERT INTO lote (id, n) VALUES ('j', 9)").run(), lote("k", "l")]);
  passos["solta + lote"] = await db.prepare("SELECT count(*) AS n FROM lote").first();

  return passos;
}

describe("D1 dos testes · concorrência, isolamento e rollback", () => {
  it("dois lotes simultâneos se comportam igual nos dois motores", async () => {
    const real = await bateriaConcorrente(await d1Real());
    const rapido = await bateriaConcorrente(new D1SobreSqlite() as any);
    for (const k of Object.keys(real)) {
      expect(rapido[k], `divergiu em "${k}"`).toEqual(real[k]);
    }
  }, 180_000);
});

// ─────────────────────────────────────────────────────────────────────────────
// Encerramento do harness.
//
// Este caso existe por um defeito que só o D1 REAL mostrava, e que derrubou 99 arquivos de teste
// com os testes passando e o teardown falhando: o `db` do Miniflare é um stub para o processo
// workerd, e depois de `mf.dispose()` ele fica ENVENENADO. Tocar em qualquer propriedade dele —
// inclusive perguntar se existe um `close` — lança. Uma versão do `dispose` do harness fazia
// `await mf.dispose()` e só então `db.close?.()`.
//
// O motor rápido nunca chega perto disso: ele não tem stub nenhum. É o tipo de divergência que
// justifica o portão do D1 real existir.
// ─────────────────────────────────────────────────────────────────────────────

describe("harness · encerrar não pode explodir", () => {
  it("o stub do Miniflare fica envenenado depois do dispose — tocar nele lança", async () => {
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

    // não é paranoia: é o comportamento que derrubou os 99 arquivos
    expect(() => db.close?.()).toThrow(/poisoned/i);
  }, 60_000);

  it("o adaptador local fecha sem reclamar, e fechar duas vezes não quebra", () => {
    const db = new D1SobreSqlite();
    db.close();
    expect(() => db.close()).not.toThrow();
  });

  it("dispose do harness real termina limpo no motor em uso", async () => {
    // roda sob os DOIS portões: `npm test` cobre o SQLite, `npm run test:d1` cobre o Miniflare.
    // É o mesmo teste; o que muda é quem responde por baixo.
    const { makeHarness } = await import("./helpers/worker");
    const h = await makeHarness();
    await expect(h.dispose()).resolves.toBeUndefined();
  }, 120_000);
});
