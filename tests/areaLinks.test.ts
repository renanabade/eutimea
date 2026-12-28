// tests/areaLinks.test.ts — CONTRATO do vínculo por ÁREA (N17, migrations/0017).
//
// Uma PASTA do Caderno pode apontar pra uma categoria (life-area) via note_pages.category_id; uma
// SEÇÃO das Tarefas via sources.config.section_links. Estes testes falam HTTP de verdade com o
// Worker sobre um D1 efêmero (as MESMAS migrations do repo — 0017 incluso), então provam:
//   • vínculo CRIADO e devolvido no GET;
//   • posse da categoria conferida (§9) — não dá pra vincular à área de outra conta;
//   • cascade CALMO: apagar a área SOLTA o vínculo (Caderno → NULL; Tarefas → link removido) e
//     NADA some (a pasta, o texto e a seção ficam);
//   • um galho compartilhado NÃO expõe o category_id do dono (a categoria não é do membro).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function mkCategory(user: TestUser, name: string): Promise<string> {
  const r = await h.request(user.token, "POST", "/api/categories", { name });
  expect(r.status, `criar categoria "${name}"`).toBe(201);
  return r.json.category.id as string;
}
async function tree(token: string) {
  const r = await h.request(token, "GET", "/api/writing");
  expect(r.status).toBe(200);
  return r.json.pages as any[];
}
const find = (pages: any[], id: string) => pages.find((p) => p.id === id);

// =====================================================================================
describe("Caderno · pasta vinculada a uma Área (note_pages.category_id)", () => {
  it("cria a pasta JÁ vinculada e o GET devolve o category_id", async () => {
    const user = await h.createUser("Ana");
    const catId = await mkCategory(user, "Casa");

    const created = await h.request(user.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Casa",
      category_id: catId,
    });
    expect(created.status).toBe(201);
    expect(created.json.page.category_id).toBe(catId);

    const folder = find(await tree(user.token), created.json.page.id);
    expect(folder).toBeDefined();
    expect(folder.category_id).toBe(catId);
  });

  it("§9 · não vincula à categoria de OUTRA conta nem a uma inexistente (422, nada criado)", async () => {
    const ana = await h.createUser("Ana");
    const beto = await h.createUser("Beto");
    const betoCat = await mkCategory(beto, "Casa do Beto");

    const alheia = await h.request(ana.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Roubada",
      category_id: betoCat,
    });
    expect(alheia.status).toBe(422);
    expect(alheia.json.error).toBe("invalid_category");

    const fantasma = await h.request(ana.token, "POST", "/api/writing", {
      kind: "folder",
      title: "Fantasma",
      category_id: "nao-existe",
    });
    expect(fantasma.status).toBe(422);

    // nada dessas ficou na árvore da Ana
    const t = await tree(ana.token);
    expect(t.some((p) => p.title === "Roubada" || p.title === "Fantasma")).toBe(false);
  });

  it("cascade CALMO · apagar a Área solta o vínculo (category_id → NULL); a pasta e o texto FICAM", async () => {
    const user = await h.createUser("Ana");
    const catId = await mkCategory(user, "Casa");
    const folder = (
      await h.request(user.token, "POST", "/api/writing", {
        kind: "folder",
        title: "Casa",
        category_id: catId,
      })
    ).json.page.id as string;
    // uma página DENTRO da pasta — não pode sumir quando a área cair
    const page = (
      await h.request(user.token, "POST", "/api/writing", {
        kind: "page",
        title: "Wi-Fi",
        parent_id: folder,
        body: "senha: 1234",
      })
    ).json.page.id as string;

    const del = await h.request(user.token, "DELETE", `/api/categories/${catId}`);
    expect(del.status).toBe(200);

    const t = await tree(user.token);
    const f = find(t, folder);
    expect(f, "a pasta continua viva").toBeDefined();
    expect(f.category_id, "o vínculo virou NULL (ON DELETE SET NULL)").toBeNull();
    const p = find(t, page);
    expect(p, "a página dentro dela continua viva").toBeDefined();
    expect(p.body).toBe("senha: 1234");
  });

  it("galho compartilhado NÃO expõe o category_id do dono (a categoria não é do membro)", async () => {
    const owner = await h.createUser("Dona");
    const member = await h.createUser("Convidado");
    const catId = await mkCategory(owner, "Nossa casa");
    const folder = (
      await h.request(owner.token, "POST", "/api/writing", {
        kind: "folder",
        title: "Casa",
        category_id: catId,
      })
    ).json.page.id as string;

    const inv = await h.request(owner.token, "POST", `/api/writing/${folder}/invite`);
    expect(inv.status).toBe(201);
    const joined = await h.request(member.token, "POST", `/api/invites/${inv.json.token}/accept`);
    expect(joined.status).toBe(201);

    // o dono vê o vínculo; o membro vê a pasta, mas category_id vem NULL (não vaza a área alheia)
    expect(find(await tree(owner.token), folder).category_id).toBe(catId);
    const memberFolder = find(await tree(member.token), folder);
    expect(memberFolder).toBeDefined();
    expect(memberFolder.category_id).toBeNull();
  });
});

// =====================================================================================
describe("Tarefas · seção vinculada a uma Área (sources.config.section_links)", () => {
  async function mkTaskBoard(user: TestUser): Promise<string> {
    const r = await h.request(user.token, "POST", "/api/sources", {
      type: "tasks",
      title: "A fazer",
      category_ids: [],
    });
    expect(r.status).toBe(201);
    return r.json.source.id as string;
  }
  async function getSource(token: string, id: string) {
    const r = await h.request(token, "GET", "/api/sources");
    expect(r.status).toBe(200);
    return (r.json.sources as any[]).find((s) => s.id === id);
  }

  // 0025 (docs/ENCRYPTION.md): sections passou de string[] (nome = id) pra [{id,label}] — o
  // PATCH manda o formato LEGADO (string solta) de propósito: prova que a conversão nome→id
  // acontece na hora e que section_links é remapeado JUNTO, pra chave nova (o id), sem quebrar o
  // vínculo por Área.
  it("grava e devolve o vínculo da seção; apagar a Área o SOLTA e a seção FICA", async () => {
    const user = await h.createUser("Ana");
    const catId = await mkCategory(user, "Casa");
    const srcId = await mkTaskBoard(user);

    // vincula a seção "Casa" à área (o que a página da Área faz ao clicar em "Tarefas desta área")
    const patched = await h.request(user.token, "PATCH", `/api/sources/${srcId}`, {
      config: { sections: ["Casa"], section_links: { Casa: catId } },
    });
    expect(patched.status).toBe(200);
    const sectionId = patched.json.source.config.sections[0].id as string;
    expect(patched.json.source.config.sections[0].label).toBe("Casa");
    expect(patched.json.source.config.section_links[sectionId]).toBe(catId);

    const before = await getSource(user.token, srcId);
    expect(before.config.sections.some((s: any) => s.id === sectionId && s.label === "Casa")).toBe(true);
    expect(before.config.section_links[sectionId]).toBe(catId);

    // apaga a Área → cascade calmo: a SEÇÃO fica, o VÍNCULO é solto
    const del = await h.request(user.token, "DELETE", `/api/categories/${catId}`);
    expect(del.status).toBe(200);

    const after = await getSource(user.token, srcId);
    expect(
      after.config.sections.some((s: any) => s.id === sectionId),
      "a seção não some",
    ).toBe(true);
    expect(after.config.section_links?.[sectionId], "o vínculo foi solto").toBeUndefined();
  });

  it("renomear a Área NÃO órfã o vínculo (chave é o category_id, não o nome)", async () => {
    // M11 registrava "vínculo chaveado pelo NOME da área — renomear órfã em silêncio".
    // O vínculo real é section_links[<id da SEÇÃO>] = <category_id>: o nome da ÁREA não participa
    // da chave (e, desde 0025, nem o nome da SEÇÃO — a chave é o id opaco). PATCH no nome da área
    // e o link por id segue inteiro.
    const user = await h.createUser("Ana");
    const catId = await mkCategory(user, "Casa");
    const srcId = await mkTaskBoard(user);
    const created = await h.request(user.token, "PATCH", `/api/sources/${srcId}`, {
      config: { sections: ["Casa"], section_links: { Casa: catId } },
    });
    const sectionId = created.json.source.config.sections[0].id as string;

    const renamed = await h.request(user.token, "PATCH", `/api/categories/${catId}`, { name: "Lar" });
    expect(renamed.status).toBe(200);
    expect(renamed.json.category.name).toBe("Lar");

    const src = await getSource(user.token, srcId);
    const links = src.config.section_links as Record<string, string>;
    const sections = src.config.sections as { id: string; label: string }[];
    // o vínculo e a seção continuam exatamente como estavam
    expect(links[sectionId], "o link por id sobrevive ao rename").toBe(catId);
    expect(sections.find((s) => s.id === sectionId)?.label, "a seção continua listada").toBe("Casa");

    // a busca do TasksBoard (por VALOR: sectionLinks[id] === category.id && sections tem esse id)
    // continua achando a seção → a etiqueta "· nome" não quebra
    const found = Object.keys(links).find((id) => links[id] === catId && sections.some((s) => s.id === id));
    expect(found).toBe(sectionId);

    // e o leitor das Tarefas (catById.get(catId)) resolve pro nome NOVO — a etiqueta acompanha
    const cats = await h.request(user.token, "GET", "/api/categories");
    const cat = (cats.json.categories as any[]).find((c) => c.id === catId);
    expect(cat?.name, "a etiqueta da seção mostra o nome novo").toBe("Lar");
  });

  it("apagar UMA área não mexe no vínculo de OUTRA seção (scrub cirúrgico)", async () => {
    const user = await h.createUser("Ana");
    const casa = await mkCategory(user, "Casa");
    const trabalho = await mkCategory(user, "Trabalho");
    const srcId = await mkTaskBoard(user);
    const created = await h.request(user.token, "PATCH", `/api/sources/${srcId}`, {
      config: { sections: ["Casa", "Trabalho"], section_links: { Casa: casa, Trabalho: trabalho } },
    });
    const sections = created.json.source.config.sections as { id: string; label: string }[];
    const casaId = sections.find((s) => s.label === "Casa")!.id;
    const trabalhoId = sections.find((s) => s.label === "Trabalho")!.id;

    await h.request(user.token, "DELETE", `/api/categories/${casa}`);

    const r = await h.request(user.token, "GET", "/api/sources");
    const src = (r.json.sources as any[]).find((s) => s.id === srcId);
    expect(src.config.section_links[casaId]).toBeUndefined();
    expect(src.config.section_links[trabalhoId], "o vínculo da outra área sobrevive").toBe(trabalho);
    // as seções ficam intactas (mesmos ids, mesmos rótulos)
    expect(src.config.sections).toEqual(
      expect.arrayContaining([
        { id: casaId, label: "Casa" },
        { id: trabalhoId, label: "Trabalho" },
      ]),
    );
  });
});
