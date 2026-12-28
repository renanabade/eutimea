// tests/param-limits.test.ts — o teto de ~100 parâmetros por statement do D1.
//
// LIMITS.sources = 200, então um `IN (?,?,…)` com um placeholder por id estoura (→ 500) numa
// conta grande. Estes testes forjam ~150 ids em cada call-site corrigido e provam que o
// endpoint RESPONDE (não 500) e devolve o MESMO conjunto de dados:
//   • completion GET / (caminho quente do Hoje) — corrigido por CHUNKING de `shared`;
//   • scenarios duplicate (fetchWithItems) — corrigido por SUBQUERY contra sources.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { sourceKey } from "@shared/keys";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

describe("D1 param-limit · completion GET com muitas fontes compartilhadas (chunking)", () => {
  it("~150 fontes compartilhadas → 200 (não 500), com done_keys + authors corretos", { timeout: 60_000 }, async () => {
    const owner = await h.createUser("Dono150");
    const member = await h.createUser("Membro");

    // 150 fontes do dono, cada uma COM um convidado → sharedSourceIds(owner) devolve as 150
    // (segundo ramo: "minhas fontes que têm membro"). É o que fazia o IN estourar.
    const N = 150;
    const sharedIds = Array.from({ length: N }, (_, i) => `sh-${owner.id}-${i}`);
    const sharedRows = sharedIds.map((id) => ({ id, owner: owner.id, member: member.id }));
    await h.db.batch([
      h.db
        .prepare(
          `INSERT INTO sources (id, user_id, type, title)
         SELECT json_extract(value, '$.id'), json_extract(value, '$.owner'), 'list', 'Compartilhada'
         FROM json_each(?1)`,
        )
        .bind(JSON.stringify(sharedRows)),
      h.db
        .prepare(
          `INSERT INTO source_members (source_id, user_id)
         SELECT json_extract(value, '$.id'), json_extract(value, '$.member')
         FROM json_each(?1)`,
        )
        .bind(JSON.stringify(sharedRows)),
    ]);
    const stmts = [];
    // uma marca numa fonte compartilhada, feita PELO MEMBRO (autor != quem consulta)
    const sharedKey = sourceKey(sharedIds[0]!, "2026-07-18", "item-a");
    stmts.push(
      h.db
        .prepare(
          "INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
        )
        .bind(sharedKey, member.id, sharedIds[0]!, "2026-07-18", "2026-07-18T10:00:00.000Z"),
    );
    // uma marca numa fonte PESSOAL (sem convidado), feita pelo próprio dono
    stmts.push(
      h.db
        .prepare("INSERT INTO sources (id, user_id, type, title) VALUES (?1, ?2, 'list', ?3)")
        .bind(`own-${owner.id}`, owner.id, "Pessoal"),
    );
    const ownKey = sourceKey(`own-${owner.id}`, "2026-07-18", "item-b");
    stmts.push(
      h.db
        .prepare(
          "INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
        )
        .bind(ownKey, owner.id, `own-${owner.id}`, "2026-07-18", "2026-07-18T11:00:00.000Z"),
    );
    await h.db.batch(stmts);

    const res = await h.request(owner.token, "GET", "/api/completion?scope_prefix=");
    expect(res.status).toBe(200); // antes do chunking: 500 (params > ~100)

    const doneKeys: string[] = res.json.done_keys;
    // sem duplicata apesar de N/90 = 2 blocos (dedup por source_key)
    expect(new Set(doneKeys).size).toBe(doneKeys.length);
    expect(doneKeys).toContain(sharedKey); // marca do membro numa fonte compartilhada
    expect(doneKeys).toContain(ownKey); // marca própria numa fonte pessoal

    // authors: só a chave de fonte COMPARTILHADA expõe quem marcou (o membro); a pessoal não
    expect(res.json.authors[sharedKey]).toBe(member.id);
    expect(res.json.authors[ownKey]).toBeUndefined();
  });

  it("sem fontes compartilhadas segue funcionando (uma query só)", async () => {
    const u = await h.createUser("Solo");
    await h.db
      .prepare("INSERT INTO sources (id, user_id, type, title) VALUES (?1, ?2, 'list', 'P')")
      .bind(`solo-${u.id}`, u.id)
      .run();
    const k = sourceKey(`solo-${u.id}`, "2026-07-18", "x");
    await h.db
      .prepare(
        "INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
      )
      .bind(k, u.id, `solo-${u.id}`, "2026-07-18", "2026-07-18T09:00:00.000Z")
      .run();

    const res = await h.request(u.token, "GET", "/api/completion?scope_prefix=");
    expect(res.status).toBe(200);
    expect(res.json.done_keys).toEqual([k]);
    expect(res.json.authors).toEqual({});
  });
});

describe("D1 param-limit · scenarios duplicate com muitas fontes (subquery)", () => {
  it("~150 fontes na Rotina 1 → duplicate responde 201 e clona todas (não 500)", { timeout: 60_000 }, async () => {
    const u = await h.createUser("Grande");

    const N = 150;
    const rows = Array.from({ length: N }, (_, index) => ({
      id: `dup-${u.id}-${index}`,
      userId: u.id,
      title: `S${index}`,
      itemTitle: `Item ${index}`,
      position: index,
    }));
    // scenario_id omitido = NULL = Rotina 1 (a ativa por padrão). O setup em JSON evita que
    // centenas de statements concorram com os demais arquivos da suíte no mesmo Miniflare.
    await h.db.batch([
      h.db
        .prepare(
          `INSERT INTO sources (id, user_id, type, title, position)
         SELECT json_extract(value, '$.id'), json_extract(value, '$.userId'), 'list',
                json_extract(value, '$.title'), json_extract(value, '$.position')
         FROM json_each(?1)`,
        )
        .bind(JSON.stringify(rows)),
      h.db
        .prepare(
          `INSERT INTO source_items (id, source_id, user_id, title, position)
         SELECT 'it-' || json_extract(value, '$.id'), json_extract(value, '$.id'),
                json_extract(value, '$.userId'), json_extract(value, '$.itemTitle'), 0
         FROM json_each(?1)`,
        )
        .bind(JSON.stringify(rows)),
    ]);

    const dup = await h.request(u.token, "POST", "/api/scenarios", {
      name: "Cópia",
      mode: "duplicate",
      today: "2026-07-18",
    });
    expect(dup.status).toBe(201); // fetchWithItems por subquery: sem estouro de parâmetros
    const dupId = dup.json.scenario.id as string;

    const all = (await h.request(u.token, "GET", "/api/sources")).json.sources as { scenario_id: string | null }[];
    expect(all.length).toBe(N * 2); // 150 originais (NULL) + 150 clones (na rotina nova)
    expect(all.filter((s) => s.scenario_id === dupId).length).toBe(N);
    expect(all.filter((s) => s.scenario_id === null).length).toBe(N);
  });
});
