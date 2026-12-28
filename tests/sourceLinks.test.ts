// tests/sourceLinks.test.ts — CONTRATO do vínculo por FONTE (migrations/0020).
//
// Decisão do autor (2026-07-26): o Caderno e as Tarefas deixam de se vincular à ÁREA e passam a
// se vincular à FONTE — "só na fonte mesmo, vai ficar com opção demais". Uma PASTA do Caderno
// aponta pra uma fonte via note_pages.source_id; a SEÇÃO das Tarefas via
// sources.config.section_source_links (JSON, sem migração). Fala HTTP de verdade com o Worker
// sobre um D1 efêmero (as MESMAS migrations do repo), então prova:
//   • vínculo CRIADO e devolvido no GET;
//   • posse da fonte conferida (§9) — não dá pra vincular à fonte de outra conta;
//   • cascade CALMO: apagar a FONTE não leva a pasta junto (o vínculo fica órfão e resolve pra
//     nada no leitor — o texto do usuário nunca some por tabela);
//   • o vínculo por ÁREA (0017) continua de pé — quem já tinha não perdeu nada.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function mkSource(user: TestUser, title: string, type = "workout"): Promise<string> {
  const r = await h.request(user.token, "POST", "/api/sources", { type, title, category_ids: [] });
  expect(r.status, `criar fonte "${title}"`).toBe(201);
  return r.json.source.id as string;
}
async function tree(token: string) {
  const r = await h.request(token, "GET", "/api/writing");
  expect(r.status).toBe(200);
  return r.json.pages as any[];
}
const find = (pages: any[], id: string) => pages.find((p) => p.id === id);

describe("Caderno · pasta vinculada a uma FONTE (note_pages.source_id)", () => {
  it("cria a pasta JÁ vinculada e o GET devolve o source_id", async () => {
    const user = await h.createUser("Ana");
    const srcId = await mkSource(user, "Academia");

    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Academia",
      source_id: srcId,
    });
    expect(created.status).toBe(201);
    expect(created.json.page.source_id).toBe(srcId);

    const folder = find(await tree(user.token), created.json.page.id);
    expect(folder).toBeDefined();
    expect(folder.source_id).toBe(srcId);
  });

  it("§9 · não vincula à fonte de OUTRA conta nem a uma inexistente (422, nada criado)", async () => {
    const ana = await h.createUser("Ana");
    const beto = await h.createUser("Beto");
    const betoSrc = await mkSource(beto, "Academia do Beto");

    const alheia = await h.request(ana.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Roubada",
      source_id: betoSrc,
    });
    expect(alheia.status).toBe(422);
    expect(alheia.json.error).toBe("invalid_source");

    const fantasma = await h.request(ana.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Fantasma",
      source_id: "nao-existe",
    });
    expect(fantasma.status).toBe(422);
    expect(fantasma.json.error).toBe("invalid_source");

    expect(await tree(ana.token)).toHaveLength(0);
  });

  it("cascade CALMO · apagar a FONTE não leva a pasta nem o texto junto", async () => {
    const user = await h.createUser("Ana");
    const srcId = await mkSource(user, "Academia");
    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Academia",
      source_id: srcId,
    });
    const folderId = created.json.page.id as string;
    const page = await h.request(user.token, "POST", "/api/writing", {
      kind: "page",
      title: "Série A",
      parent_id: folderId,
      body: "agachamento",
    });
    expect(page.status).toBe(201);

    const del = await h.request(user.token, "DELETE", `/api/sources/${srcId}`);
    expect(del.status).toBe(200);

    const pages = await tree(user.token);
    expect(find(pages, folderId), "a pasta continua de pé").toBeDefined();
    expect(find(pages, page.json.page.id).body).toBe("agachamento");
  });

  it("os dois vínculos convivem: o de ÁREA (0017) continua sendo aceito e devolvido", async () => {
    const user = await h.createUser("Ana");
    const cat = await h.request(user.token, "POST", "/api/categories", { name: "Corpo" });
    expect(cat.status).toBe(201);
    const srcId = await mkSource(user, "Academia");

    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Academia",
      source_id: srcId,
      category_id: cat.json.category.id,
    });
    expect(created.status).toBe(201);
    expect(created.json.page.source_id).toBe(srcId);
    expect(created.json.page.category_id).toBe(cat.json.category.id);
  });
});

describe("Tarefas · seção vinculada a uma FONTE (config.section_source_links)", () => {
  // 0025 (docs/ENCRYPTION.md): sections passou de string[] (o NOME é o id) pra [{id,label}] — o
  // rótulo vira Classe C, cifrado à parte; o PATCH aqui manda o formato LEGADO (string solta) de
  // propósito, pra provar que uma chamada direta à API (sem passar pelo cliente atualizado) ainda
  // funciona: o servidor converte na hora (mint de id + mapa irmão remapeado pra chave nova).
  it("grava e devolve o mapa irmão remapeado por ID, sem tocar no section_links por área", async () => {
    const user = await h.createUser("Ana");
    const boardId = await mkSource(user, "A fazer", "tasks");
    const srcId = await mkSource(user, "Academia");

    const up = await h.request(user.token, "PATCH", `/api/sources/${boardId}`, {
      config: {
        sections: ["Academia"],
        section_source_links: { Academia: srcId },
      },
    });
    expect(up.status).toBe(200);

    const list = await h.request(user.token, "GET", "/api/sources");
    const board = (list.json.sources as any[]).find((s) => s.id === boardId);
    // sections vira [{id,label}] — o rótulo continua "Academia", legível (a cifra é transparente
    // pro cliente); o id é opaco, gerado pelo servidor na conversão.
    expect(board.config.sections).toHaveLength(1);
    expect(board.config.sections[0].label).toBe("Academia");
    const sectionId = board.config.sections[0].id as string;
    expect(typeof sectionId).toBe("string");
    // section_source_links segue a MESMA chave (id) — nunca mais o nome "Academia".
    expect(board.config.section_source_links).toEqual({ [sectionId]: srcId });
  });

  it("renomear a fonte NÃO órfã o vínculo (a busca é por id, não por nome)", async () => {
    const user = await h.createUser("Ana");
    const boardId = await mkSource(user, "A fazer", "tasks");
    const srcId = await mkSource(user, "Academia");
    await h.request(user.token, "PATCH", `/api/sources/${boardId}`, {
      config: { sections: ["Academia"], section_source_links: { Academia: srcId } },
    });

    const ren = await h.request(user.token, "PATCH", `/api/sources/${srcId}`, { title: "Musculação" });
    expect(ren.status).toBe(200);

    const list = await h.request(user.token, "GET", "/api/sources");
    const board = (list.json.sources as any[]).find((s) => s.id === boardId);
    // o VALOR (id) é o que amarra — o nome de batismo da seção fica, o vínculo continua achável
    expect(Object.values(board.config.section_source_links)).toContain(srcId);
  });

  it("renomear a SEÇÃO (mesmo id, novo label) não órfã os itens dela", async () => {
    const user = await h.createUser("Ana");
    const boardId = await mkSource(user, "A fazer", "tasks");
    // 1ª conversão: nasce com uma seção "Academia" (formato legado na entrada, novo na saída)
    const up = await h.request(user.token, "PATCH", `/api/sources/${boardId}`, {
      config: { sections: ["Academia"] },
    });
    const sectionId = up.json.source.config.sections[0].id as string;

    const item = await h.request(user.token, "POST", `/api/sources/${boardId}/items`, {
      title: "Puxada",
      kind: "task",
      payload: { section: sectionId },
    });
    expect(item.status).toBe(201);

    // renomeia a seção MANTENDO o id (o cliente sempre manda o id de volta — TasksBoard.tsx)
    const ren = await h.request(user.token, "PATCH", `/api/sources/${boardId}`, {
      config: { sections: [{ id: sectionId, label: "Musculação" }] },
    });
    expect(ren.status).toBe(200);
    expect(ren.json.source.config.sections).toEqual([{ id: sectionId, label: "Musculação" }]);

    const list = await h.request(user.token, "GET", "/api/sources");
    const board = (list.json.sources as any[]).find((s) => s.id === boardId);
    const gotItem = board.items.find((it: any) => it.id === item.json.item.id);
    // o item continua na MESMA seção (mesmo id) — só o rótulo mudou
    expect(gotItem.payload.section).toBe(sectionId);
    expect(board.config.sections).toEqual([{ id: sectionId, label: "Musculação" }]);
  });
});
