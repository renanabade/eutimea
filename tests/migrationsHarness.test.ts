// tests/migrationsHarness.test.ts — o caminho RÁPIDO do harness não pode divergir da cadeia real.
//
// O harness de teste aplicava as 54 migrations com um `batch()` por arquivo, do jeito que o
// wrangler roda. Medido: 5,1s por harness, em 94 arquivos de teste — o item mais caro do repo, e
// causa direta de "qualquer besteirinha demora". O custo não era executar o SQL: era uma ida e
// volta por statement através da API do `batch()`. Trocado por um `exec()` só, custa ~0,25s.
//
// O preço do `exec()` é exigir um statement por linha. Achatar com `replace(/\s+/g, " ")` parecia
// inofensivo e NÃO é: apaga quebra de linha dentro de string. Foi medido — a nota demo do Scott
// perdia os parágrafos do corpo, e o banco ficava diferente sem ninguém notar, porque nenhum teste
// olhava para o conteúdo semeado. Este arquivo passou a olhar.
//
// A sentinela roda os dois caminhos em bancos separados e compara o retrato completo: objetos do
// schema e TODAS as linhas semeadas pelas migrations. Se alguém "otimizar" o achatamento de novo,
// ou se uma migration nova trouxer um literal que o achatamento estrague, isto fica vermelho.

import { describe, expect, it } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { applyMigrations, applyMigrationsChain, flattenStatement } from "./helpers/worker";

async function bancoVazio() {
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
  return mf.getD1Database("DB");
}

/** Schema + tudo que as migrations semearam. `datetime('now')` é normalizado: os dois bancos são
 *  criados em instantes diferentes, e o segundo seria sempre "mais novo" que o primeiro. */
async function retrato(db: any) {
  const objetos = await db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name, tbl_name")
    .all();
  const semData = (v: unknown) =>
    typeof v === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(v) ? "<datetime>" : v;

  const linhas: Record<string, unknown[]> = {};
  for (const o of objetos.results as any[]) {
    if (o.type !== "table") continue;
    if (String(o.name).startsWith("sqlite_") || String(o.name).startsWith("_cf")) continue;
    const r = await db.prepare(`SELECT * FROM "${o.name}"`).all();
    if (!r.results.length) continue;
    linhas[o.name] = (r.results as Record<string, unknown>[]).map((linha) =>
      Object.fromEntries(Object.entries(linha).map(([k, v]) => [k, semData(v)])),
    );
  }
  // o texto guardado em sqlite_master.sql carrega a indentação original; o caminho rápido achata.
  // O que precisa ser idêntico é a ESTRUTURA, não o recuo — então normaliza-se só o espaçamento.
  const estrutura = (objetos.results as any[]).map((o) => ({
    ...o,
    sql: o.sql ? String(o.sql).replace(/\s+/g, " ").trim() : o.sql,
  }));
  return { estrutura, linhas };
}

describe("harness de migrations · o atalho não pode mentir", () => {
  it("o caminho rápido produz o MESMO banco que a cadeia real do wrangler", async () => {
    const lento = await bancoVazio();
    await applyMigrationsChain(lento);

    const rapido = await bancoVazio();
    await applyMigrations(rapido);

    const a = await retrato(lento);
    const b = await retrato(rapido);

    expect(b.estrutura).toEqual(a.estrutura);
    expect(Object.keys(b.linhas).sort()).toEqual(Object.keys(a.linhas).sort());
    for (const tabela of Object.keys(a.linhas)) {
      expect(b.linhas[tabela], `linhas semeadas divergiram em ${tabela}`).toEqual(a.linhas[tabela]);
    }
  }, 180_000);

  it("o intervalo parcial (`through`) também confere nos dois caminhos", async () => {
    const lento = await bancoVazio();
    await applyMigrationsChain(lento, { through: 30 });
    const rapido = await bancoVazio();
    await applyMigrations(rapido, { through: 30 });

    const a = await retrato(lento);
    const b = await retrato(rapido);
    expect(b.estrutura).toEqual(a.estrutura);
    expect(b.linhas).toEqual(a.linhas);
    // e o recorte é real: aplicar só até a 30 deixa o banco menor que o completo
    const completo = await bancoVazio();
    await applyMigrations(completo);
    expect((await retrato(completo)).estrutura.length).toBeGreaterThan(a.estrutura.length);
  }, 180_000);

  it("achatar preserva quebra de linha DENTRO de literal — recusando achatar", () => {
    // este é o defeito concreto que a otimização ingênua causou: o corpo da nota demo
    expect(flattenStatement("INSERT INTO t (b) VALUES ('linha um\n\nlinha dois');")).toBeNull();
    // fora do literal, quebra e indentação viram um espaço só
    expect(flattenStatement("CREATE TABLE t (\n  a TEXT,\n  b INT\n);")).toBe("CREATE TABLE t ( a TEXT, b INT );");
    // aspas escapadas por duplicação não confundem o scanner
    expect(flattenStatement("INSERT INTO t (b)\nVALUES ('d''água');")).toBe("INSERT INTO t (b) VALUES ('d''água');");
    // identificador entre colchetes é literal também
    expect(flattenStatement("SELECT [uma\ncoluna] FROM t;")).toBeNull();
  });
});
