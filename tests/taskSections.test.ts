// tests/taskSections.test.ts — CONTRATO da conversão nome→id das seções de Tarefas
// (migrations/0025_tasks_section_id.sql, docs/ENCRYPTION.md). A última tabela com texto claro:
// `sources.config_json.sections`/`section_links` e `source_items.payload_json.section` guardavam
// o NOME da seção como identificador — worker/lib/sourceCrypto.ts explica o porquê disso ter
// ficado de fora de 0023. Este arquivo prova a REGRA DURA do produto: a conversão não muda NADA
// pro usuário — mesmo quadro, mesmas seções, mesmos itens dentro, mesma ordem.
//
// backfillUser é chamado como UNIDADE (sem HTTP) pra simular contas com dado LEGADO real (inserido
// direto no D1, como uma conta que nasceu antes desta migration) — mesmo padrão de
// tests/backfillUser.test.ts.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { backfillUser } from "../worker/lib/backfill";
import type { Env } from "../worker/env";

const KEK = randomBytes(32).toString("base64");

describe("Tarefas · conversão de seção NOME→ID (0025)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  const env = () => ({ CONTENT_KEK: KEK }) as Env;

  /** Insere uma fonte `tasks` LEGADA (como uma conta que nasceu antes de 0025): sections[] são os
   *  PRÓPRIOS nomes, section_links chaveado por nome, itens com payload.section = nome direto. */
  async function seedLegacyBoard(
    userId: string,
    opts: {
      sections: string[];
      links?: Record<string, string>;
      items: { title: string; section: string; position: number }[];
    },
  ): Promise<{ srcId: string; itemIds: string[] }> {
    const srcId = crypto.randomUUID();
    const config: Record<string, unknown> = { sections: opts.sections };
    if (opts.links) config.section_links = opts.links;
    await h.db
      .prepare("INSERT INTO sources (id, user_id, type, title, config_json, position) VALUES (?1,?2,'tasks',?3,?4,0)")
      .bind(srcId, userId, "A fazer", JSON.stringify(config))
      .run();
    const itemIds: string[] = [];
    for (const it of opts.items) {
      const itemId = crypto.randomUUID();
      itemIds.push(itemId);
      await h.db
        .prepare(
          "INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position) VALUES (?1,?2,?3,'task',?4,?5,?6)",
        )
        .bind(itemId, srcId, userId, it.title, JSON.stringify({ section: it.section, state: "active" }), it.position)
        .run();
    }
    return { srcId, itemIds };
  }

  it("quadro com seções e itens: depois da conversão, cada item continua na MESMA seção, mesmo nome visível, mesma ordem", async () => {
    const user = await h.createUser("Marina");
    const { srcId, itemIds } = await seedLegacyBoard(user.id, {
      sections: ["Casa", "Trabalho", "Recados"],
      links: { Casa: "cat-casa-fake" },
      items: [
        { title: "Lavar louça", section: "Casa", position: 0 },
        { title: "Relatório", section: "Trabalho", position: 1 },
        { title: "Comprar pão", section: "", position: 2 }, // sem seção — precisa sobreviver também
        { title: "Ligar pro dentista", section: "Recados", position: 3 },
      ],
    });

    const before = await h.request(user.token, "GET", "/api/sources");
    const boardBefore = (before.json.sources as any[]).find((s) => s.id === srcId);
    // ANTES do backfill: o leitor já sintetiza {id,label} com id === nome (formato legado) — o
    // quadro do usuário já renderiza certo mesmo sem a conversão física ter rodado ainda.
    expect(boardBefore.config.sections.map((s: any) => s.label)).toEqual(["Casa", "Trabalho", "Recados"]);

    const result = await backfillUser(h.db, env(), user.id);
    if ("disabled" in result) throw new Error("não deveria estar desabilitado");
    expect(result.by_table.converted.tasks_sections).toBeGreaterThanOrEqual(1);

    const after = await h.request(user.token, "GET", "/api/sources");
    const board = (after.json.sources as any[]).find((s) => s.id === srcId);

    // MESMOS rótulos, NA MESMA ORDEM — a régua "nada muda pro usuário"
    const labels = (board.config.sections as { id: string; label: string }[]).map((s) => s.label);
    expect(labels).toEqual(["Casa", "Trabalho", "Recados"]);

    const idOf = new Map((board.config.sections as { id: string; label: string }[]).map((s) => [s.label, s.id]));
    const items = (board.items as any[]).sort((a, b) => a.position - b.position);
    expect(items.map((it) => it.title)).toEqual(["Lavar louça", "Relatório", "Comprar pão", "Ligar pro dentista"]);
    expect(items[0].payload.section).toBe(idOf.get("Casa"));
    expect(items[1].payload.section).toBe(idOf.get("Trabalho"));
    expect(items[2].payload.section).toBe(""); // sem seção continua sem seção
    expect(items[3].payload.section).toBe(idOf.get("Recados"));

    // o vínculo por Área também migrou de nome pra id (mesmo mapa irmão de section_links)
    expect(board.config.section_links[idOf.get("Casa")!]).toBe("cat-casa-fake");

    // nenhum item ficou ÓRFÃO: todo id em payload.section (não vazio) existe em config.sections
    const validIds = new Set(idOf.values());
    for (const it of items) {
      if (it.payload.section) expect(validIds.has(it.payload.section), `item "${it.title}" órfão`).toBe(true);
    }
  });

  it("conversão é IDEMPOTENTE: rodar 2x não duplica seção nem órfã item", async () => {
    const user = await h.createUser("Duplicavel");
    const { srcId } = await seedLegacyBoard(user.id, {
      sections: ["Hoje", "Semana"],
      items: [
        { title: "A", section: "Hoje", position: 0 },
        { title: "B", section: "Semana", position: 1 },
        { title: "C", section: "Hoje", position: 2 },
      ],
    });

    const first = await backfillUser(h.db, env(), user.id);
    if ("disabled" in first) throw new Error("não deveria estar desabilitado");
    expect(first.by_table.converted.tasks_sections).toBeGreaterThanOrEqual(1);

    const afterFirst = await h.request(user.token, "GET", "/api/sources");
    const boardFirst = (afterFirst.json.sources as any[]).find((s) => s.id === srcId);
    const sectionsFirst = boardFirst.config.sections;
    const itemsFirst = (boardFirst.items as any[])
      .map((it: any) => ({ title: it.title, section: it.payload.section }))
      .sort((a, b) => a.title.localeCompare(b.title));

    // 2ª rodada: sections_conv já é 1 — a guarda WHERE sections_conv = 0 não acha mais a fonte
    const second = await backfillUser(h.db, env(), user.id);
    if ("disabled" in second) throw new Error("não deveria estar desabilitado");
    expect(second.by_table.converted.tasks_sections ?? 0).toBe(0);
    expect(second.by_table.remaining.tasks_sections ?? 0).toBe(0);

    const afterSecond = await h.request(user.token, "GET", "/api/sources");
    const boardSecond = (afterSecond.json.sources as any[]).find((s) => s.id === srcId);
    // exatamente as MESMAS 2 seções (mesmos ids, mesmos rótulos) — nada duplicou
    expect(boardSecond.config.sections).toEqual(sectionsFirst);
    const itemsSecond = (boardSecond.items as any[])
      .map((it: any) => ({ title: it.title, section: it.payload.section }))
      .sort((a, b) => a.title.localeCompare(b.title));
    expect(itemsSecond).toEqual(itemsFirst);

    const srcRow = await h.db
      .prepare("SELECT COUNT(*) AS n FROM sources WHERE id = ?1")
      .bind(srcId)
      .first<{ n: number }>();
    expect(srcRow!.n, "não duplicou a fonte").toBe(1);
  });

  it("renomear uma seção (mesmo id, novo rótulo) continua funcionando e leva os itens junto", async () => {
    const user = await h.createUser("Renomeadora");
    const { srcId } = await seedLegacyBoard(user.id, {
      sections: ["Casa"],
      items: [
        { title: "Lavar louça", section: "Casa", position: 0 },
        { title: "Passar roupa", section: "Casa", position: 1 },
      ],
    });
    await backfillUser(h.db, env(), user.id); // converte pro formato novo

    const before = await h.request(user.token, "GET", "/api/sources");
    const boardBefore = (before.json.sources as any[]).find((s) => s.id === srcId);
    const sectionId = boardBefore.config.sections[0].id as string;

    // renomeia MANTENDO o id — é assim que TasksBoard.tsx sempre manda (o id nunca muda)
    const ren = await h.request(user.token, "PATCH", `/api/sources/${srcId}`, {
      config: { ...boardBefore.config, sections: [{ id: sectionId, label: "Faxina" }] },
    });
    expect(ren.status).toBe(200);

    const after = await h.request(user.token, "GET", "/api/sources");
    const board = (after.json.sources as any[]).find((s) => s.id === srcId);
    expect(board.config.sections).toEqual([{ id: sectionId, label: "Faxina" }]);
    // os DOIS itens continuam na mesma seção (mesmo id) — só o rótulo mudou
    for (const it of board.items as any[]) {
      expect(it.payload.section).toBe(sectionId);
    }
  });

  it("estado misto: uma fonte JÁ convertida e outra ainda LEGADA coexistem e as duas funcionam", async () => {
    const user = await h.createUser("Mista");

    // fonte A: passa pelo cliente atualizado (PATCH com {id,label}) — sections_conv=1 na hora
    const boardA = await h.request(user.token, "POST", "/api/sources", {
      type: "tasks",
      title: "Quadro A",
      category_ids: [],
    });
    const srcA = boardA.json.source.id as string;
    const patchA = await h.request(user.token, "PATCH", `/api/sources/${srcA}`, {
      config: { sections: [{ id: "sec_manual_a", label: "Pessoal" }] },
    });
    expect(patchA.status).toBe(200);
    await h.request(user.token, "POST", `/api/sources/${srcA}/items`, {
      title: "Item A",
      kind: "task",
      payload: { section: "sec_manual_a", state: "active" },
    });

    // fonte B: nunca tocada — legada de verdade (inserida direto, como conta pré-0025)
    const { srcId: srcB } = await seedLegacyBoard(user.id, {
      sections: ["Urgente"],
      items: [{ title: "Item B", section: "Urgente", position: 0 }],
    });

    const list = await h.request(user.token, "GET", "/api/sources");
    const sources = list.json.sources as any[];
    const a = sources.find((s) => s.id === srcA);
    const b = sources.find((s) => s.id === srcB);

    expect(a.config.sections).toEqual([{ id: "sec_manual_a", label: "Pessoal" }]);
    expect(a.items[0].payload.section).toBe("sec_manual_a");

    expect(b.config.sections.map((s: any) => s.label)).toEqual(["Urgente"]);
    expect(b.items[0].payload.section).toBe(b.config.sections[0].id);

    // o backfill fecha a legada sem tocar na já convertida
    const result = await backfillUser(h.db, env(), user.id);
    if ("disabled" in result) throw new Error("não deveria estar desabilitado");
    expect(result.by_table.converted.tasks_sections).toBeGreaterThanOrEqual(1);

    const listAfter = await h.request(user.token, "GET", "/api/sources");
    const aAfter = (listAfter.json.sources as any[]).find((s) => s.id === srcA);
    const bAfter = (listAfter.json.sources as any[]).find((s) => s.id === srcB);
    // A não mudou (já estava convertida — a guarda `sections_conv=0` não a encontrou de novo)
    expect(aAfter.config.sections).toEqual([{ id: "sec_manual_a", label: "Pessoal" }]);
    // B convergiu pro mesmo formato, com o mesmo rótulo e o item ainda na seção certa
    expect(bAfter.config.sections.map((s: any) => s.label)).toEqual(["Urgente"]);
    expect(bAfter.items[0].payload.section).toBe(bAfter.config.sections[0].id);
  });
});
