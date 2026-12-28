// tests/taskSections.test.ts: CONTRACT of the name→id conversion of Tasks sections
// (migrations/0025_tasks_section_id.sql, docs/ENCRYPTION.md). The last table with plaintext:
// `sources.config_json.sections`/`section_links` and `source_items.payload_json.section` stored the section NAME as
// identifier. worker/lib/sourceCrypto.ts explains why this was left out of 0023. This file proves the product's
// HARD RULE: the conversion changes NOTHING for the user: same board, same sections, same items inside, same order.
//
// backfillUser is called as a UNIT (without HTTP) to simulate accounts with real LEGACY data (inserted directly
// into D1, like an account born before this migration), same pattern as tests/backfillUser.test.ts.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";
import { backfillUser } from "../worker/lib/backfill";
import type { Env } from "../worker/env";

const KEK = randomBytes(32).toString("base64");

describe("Tasks · section conversion NAME→ID (0025)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await h.dispose();
  });

  const env = () => ({ CONTENT_KEK: KEK }) as Env;

  /**
   * Inserts a LEGACY `tasks` source (like an account born before 0025): sections[] are the names themselves,
   * section_links keyed by name, items with payload.section = name directly.
   */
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

  it("board with sections and items: after the conversion, each item stays in the SAME section, same visible name, same order", async () => {
    const user = await h.createUser("Marina");
    const { srcId, itemIds } = await seedLegacyBoard(user.id, {
      sections: ["Casa", "Trabalho", "Recados"],
      links: { Casa: "cat-casa-fake" },
      items: [
        { title: "Lavar louça", section: "Casa", position: 0 },
        { title: "Relatório", section: "Trabalho", position: 1 },
        { title: "Comprar pão", section: "", position: 2 }, // without a section: needs to survive too
        { title: "Ligar pro dentista", section: "Recados", position: 3 },
      ],
    });

    const before = await h.request(user.token, "GET", "/api/sources");
    const boardBefore = (before.json.sources as any[]).find((s) => s.id === srcId);
    // BEFORE the backfill: the reader already synthesizes {id,label} with id === name (legacy format), so the
    // user's board already renders correctly even without the physical conversion having run yet.
    expect(boardBefore.config.sections.map((s: any) => s.label)).toEqual(["Casa", "Trabalho", "Recados"]);

    const result = await backfillUser(h.db, env(), user.id);
    if ("disabled" in result) throw new Error("não deveria estar desabilitado");
    expect(result.by_table.converted.tasks_sections).toBeGreaterThanOrEqual(1);

    const after = await h.request(user.token, "GET", "/api/sources");
    const board = (after.json.sources as any[]).find((s) => s.id === srcId);

    // SAME labels, IN THE SAME ORDER: the "nothing changes for the user" yardstick
    const labels = (board.config.sections as { id: string; label: string }[]).map((s) => s.label);
    expect(labels).toEqual(["Casa", "Trabalho", "Recados"]);

    const idOf = new Map((board.config.sections as { id: string; label: string }[]).map((s) => [s.label, s.id]));
    const items = (board.items as any[]).sort((a, b) => a.position - b.position);
    expect(items.map((it) => it.title)).toEqual(["Lavar louça", "Relatório", "Comprar pão", "Ligar pro dentista"]);
    expect(items[0].payload.section).toBe(idOf.get("Casa"));
    expect(items[1].payload.section).toBe(idOf.get("Trabalho"));
    expect(items[2].payload.section).toBe(""); // without a section stays without a section
    expect(items[3].payload.section).toBe(idOf.get("Recados"));

    // the link by Area also migrated from name to id (same sibling map as section_links)
    expect(board.config.section_links[idOf.get("Casa")!]).toBe("cat-casa-fake");

    // no item was ORPHANED: every id in payload.section (non-empty) exists in config.sections
    const validIds = new Set(idOf.values());
    for (const it of items) {
      if (it.payload.section) expect(validIds.has(it.payload.section), `item "${it.title}" órfão`).toBe(true);
    }
  });

  it("conversion is IDEMPOTENT: running 2x does not duplicate a section or orphan an item", async () => {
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

    // 2nd run: sections_conv is already 1, so the WHERE sections_conv = 0 guard no longer finds the source
    const second = await backfillUser(h.db, env(), user.id);
    if ("disabled" in second) throw new Error("não deveria estar desabilitado");
    expect(second.by_table.converted.tasks_sections ?? 0).toBe(0);
    expect(second.by_table.remaining.tasks_sections ?? 0).toBe(0);

    const afterSecond = await h.request(user.token, "GET", "/api/sources");
    const boardSecond = (afterSecond.json.sources as any[]).find((s) => s.id === srcId);
    // exactly the SAME 2 sections (same ids, same labels): nothing duplicated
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

  it("renaming a section (same id, new label) keeps working and takes the items along", async () => {
    const user = await h.createUser("Renomeadora");
    const { srcId } = await seedLegacyBoard(user.id, {
      sections: ["Casa"],
      items: [
        { title: "Lavar louça", section: "Casa", position: 0 },
        { title: "Passar roupa", section: "Casa", position: 1 },
      ],
    });
    await backfillUser(h.db, env(), user.id); // converts to the new format

    const before = await h.request(user.token, "GET", "/api/sources");
    const boardBefore = (before.json.sources as any[]).find((s) => s.id === srcId);
    const sectionId = boardBefore.config.sections[0].id as string;

    // renames KEEPING the id: that is how TasksBoard.tsx always sends it (the id never changes)
    const ren = await h.request(user.token, "PATCH", `/api/sources/${srcId}`, {
      config: { ...boardBefore.config, sections: [{ id: sectionId, label: "Faxina" }] },
    });
    expect(ren.status).toBe(200);

    const after = await h.request(user.token, "GET", "/api/sources");
    const board = (after.json.sources as any[]).find((s) => s.id === srcId);
    expect(board.config.sections).toEqual([{ id: sectionId, label: "Faxina" }]);
    // BOTH items stay in the same section (same id); only the label changed
    for (const it of board.items as any[]) {
      expect(it.payload.section).toBe(sectionId);
    }
  });

  it("mixed state: one source ALREADY converted and another still LEGACY coexist and both work", async () => {
    const user = await h.createUser("Mista");

    // source A: goes through the updated client (PATCH with {id,label}), sections_conv=1 immediately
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

    // source B: never touched, truly legacy (inserted directly, like a pre-0025 account)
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

    // the backfill closes the legacy one without touching the already converted one
    const result = await backfillUser(h.db, env(), user.id);
    if ("disabled" in result) throw new Error("não deveria estar desabilitado");
    expect(result.by_table.converted.tasks_sections).toBeGreaterThanOrEqual(1);

    const listAfter = await h.request(user.token, "GET", "/api/sources");
    const aAfter = (listAfter.json.sources as any[]).find((s) => s.id === srcA);
    const bAfter = (listAfter.json.sources as any[]).find((s) => s.id === srcB);
    // A did not change (it was already converted: the `sections_conv=0` guard did not find it again)
    expect(aAfter.config.sections).toEqual([{ id: "sec_manual_a", label: "Pessoal" }]);
    // B converged to the same format, with the same label and the item still in the right section
    expect(bAfter.config.sections.map((s: any) => s.label)).toEqual(["Urgente"]);
    expect(bAfter.items[0].payload.section).toBe(bAfter.config.sections[0].id);
  });
});
