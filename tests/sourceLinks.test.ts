// tests/sourceLinks.test.ts: CONTRACT of linking by SOURCE (migrations/0020).
//
// Product decision (2026-07-26): the Notebook and Tasks stop linking to the AREA and link to the SOURCE instead
// ("only at the source, otherwise there are too many options"). A Notebook FOLDER points to a source via
// note_pages.source_id; the Tasks SECTION via sources.config.section_source_links (JSON, no migration). Speaks real
// HTTP with the Worker on an ephemeral D1 (the SAME repo migrations), so it proves:
//   • link CREATED and returned on GET;
//   • ownership of the source checked (§9): cannot link to another account's source;
//   • CALM cascade: deleting the SOURCE does not take the folder along (the link is orphaned and resolves to
//     nothing in the reader; the user's text never disappears as a side effect);
//   • the link by AREA (0017) still stands: whoever had it lost nothing.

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

describe("Notebook · folder linked to a SOURCE (note_pages.source_id)", () => {
  it("creates the folder ALREADY linked and GET returns the source_id", async () => {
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

  it("§9 · does not link to ANOTHER account's source or a nonexistent one (422, nothing created)", async () => {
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

  it("CALM cascade · deleting the SOURCE takes neither the folder nor the text along", async () => {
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

  it("the two links coexist: the AREA one (0017) is still accepted and returned", async () => {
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

describe("Tasks · section linked to a SOURCE (config.section_source_links)", () => {
  // 0025 (docs/ENCRYPTION.md): sections went from string[] (the NAME is the id) to [{id,label}]: the label becomes
  // Class C, encrypted separately. The PATCH here sends the LEGACY format (loose string) on purpose, to prove that
  // a direct API call (without the updated client) still works: the server converts on the spot (mints an id +
  // sibling map remapped to the new key).
  it("writes and returns the sibling map remapped by ID, without touching section_links by area", async () => {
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
    // sections becomes [{id,label}]: the label stays "Academia", readable (encryption is transparent to the
    // client); the id is opaque, generated by the server in the conversion.
    expect(board.config.sections).toHaveLength(1);
    expect(board.config.sections[0].label).toBe("Academia");
    const sectionId = board.config.sections[0].id as string;
    expect(typeof sectionId).toBe("string");
    // section_source_links follows the SAME key (id), never again the name "Academia".
    expect(board.config.section_source_links).toEqual({ [sectionId]: srcId });
  });

  it("renaming the source does NOT orphan the link (the lookup is by id, not by name)", async () => {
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
    // the VALUE (id) is what ties: the section's original name stays, the link stays findable
    expect(Object.values(board.config.section_source_links)).toContain(srcId);
  });

  it("renaming the SECTION (same id, new label) does not orphan its items", async () => {
    const user = await h.createUser("Ana");
    const boardId = await mkSource(user, "A fazer", "tasks");
    // 1st conversion: born with an "Academia" section (legacy format in, new format out)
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

    // renames the section KEEPING the id (the client always sends the id back: TasksBoard.tsx)
    const ren = await h.request(user.token, "PATCH", `/api/sources/${boardId}`, {
      config: { sections: [{ id: sectionId, label: "Musculação" }] },
    });
    expect(ren.status).toBe(200);
    expect(ren.json.source.config.sections).toEqual([{ id: sectionId, label: "Musculação" }]);

    const list = await h.request(user.token, "GET", "/api/sources");
    const board = (list.json.sources as any[]).find((s) => s.id === boardId);
    const gotItem = board.items.find((it: any) => it.id === item.json.item.id);
    // the item stays in the SAME section (same id); only the label changed
    expect(gotItem.payload.section).toBe(sectionId);
    expect(board.config.sections).toEqual([{ id: sectionId, label: "Musculação" }]);
  });
});
