// tests/areaLinks.test.ts: CONTRACT of linking by AREA (N17, migrations/0017).
//
// A Notebook FOLDER can point to a category (life area) via note_pages.category_id; a Tasks SECTION via
// sources.config.section_links. These tests speak real HTTP to the Worker over an ephemeral D1 (the SAME repo
// migrations, 0017 included), so they prove:
//   • link CREATED and returned in the GET;
//   • category ownership checked (§9): cannot link to another account's area;
//   • CALM cascade: deleting the area RELEASES the link (Notebook → NULL; Tasks → link removed) and NOTHING
//     disappears (folder, text and section stay);
//   • a shared branch does NOT expose the owner's category_id (the category does not belong to the member).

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
describe("Notebook · folder linked to an Area (note_pages.category_id)", () => {
  it("creates the folder ALREADY linked and the GET returns the category_id", async () => {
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

  it("§9 · does not link to ANOTHER account's category nor a nonexistent one (422, nothing created)", async () => {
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

    // none of these stayed in Ana's tree
    const t = await tree(ana.token);
    expect(t.some((p) => p.title === "Roubada" || p.title === "Fantasma")).toBe(false);
  });

  it("CALM cascade · deleting the Area releases the link (category_id → NULL); folder and text STAY", async () => {
    const user = await h.createUser("Ana");
    const catId = await mkCategory(user, "Casa");
    const folder = (
      await h.request(user.token, "POST", "/api/writing", {
        kind: "folder",
        title: "Casa",
        category_id: catId,
      })
    ).json.page.id as string;
    // a page INSIDE the folder: cannot disappear when the area goes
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

  it("a shared branch does NOT expose the owner's category_id (the category is not the member's)", async () => {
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

    // the owner sees the link; the member sees the folder, but category_id comes NULL (does not leak someone else's
    // area)
    expect(find(await tree(owner.token), folder).category_id).toBe(catId);
    const memberFolder = find(await tree(member.token), folder);
    expect(memberFolder).toBeDefined();
    expect(memberFolder.category_id).toBeNull();
  });
});

// =====================================================================================
describe("Tasks · section linked to an Area (sources.config.section_links)", () => {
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

  // 0025 (docs/ENCRYPTION.md): sections went from string[] (name = id) to [{id,label}]. The PATCH sends the LEGACY
  // format (loose string) on purpose: it proves the name→id conversion happens on the spot and that section_links
  // is remapped TOGETHER, to the new key (the id), without breaking the Area link.
  it("stores and returns the section link; deleting the Area RELEASES it and the section STAYS", async () => {
    const user = await h.createUser("Ana");
    const catId = await mkCategory(user, "Casa");
    const srcId = await mkTaskBoard(user);

    // links the "Casa" section to the area (what the Area page does when clicking "Tarefas desta área")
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

    // deletes the Area → calm cascade: the SECTION stays, the LINK is released
    const del = await h.request(user.token, "DELETE", `/api/categories/${catId}`);
    expect(del.status).toBe(200);

    const after = await getSource(user.token, srcId);
    expect(
      after.config.sections.some((s: any) => s.id === sectionId),
      "a seção não some",
    ).toBe(true);
    expect(after.config.section_links?.[sectionId], "o vínculo foi solto").toBeUndefined();
  });

  it("renaming the Area does NOT orphan the link (the key is category_id, not the name)", async () => {
    // M11 recorded "link keyed by the area NAME: renaming silently orphans". The real link is
    // section_links[<SECTION id>] = <category_id>: the AREA name is not part of the key (and, since 0025, neither
    // is the SECTION name: the key is the opaque id). PATCH the area name and the link by id stays intact.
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
    // the link and the section stay exactly as they were
    expect(links[sectionId], "o link por id sobrevive ao rename").toBe(catId);
    expect(sections.find((s) => s.id === sectionId)?.label, "a seção continua listada").toBe("Casa");

    // the TasksBoard lookup (by VALUE: sectionLinks[id] === category.id && sections has that id) still finds the
    // section → the "· name" label does not break
    const found = Object.keys(links).find((id) => links[id] === catId && sections.some((s) => s.id === id));
    expect(found).toBe(sectionId);

    // and the Tasks reader (catById.get(catId)) resolves to the NEW name: the label follows
    const cats = await h.request(user.token, "GET", "/api/categories");
    const cat = (cats.json.categories as any[]).find((c) => c.id === catId);
    expect(cat?.name, "a etiqueta da seção mostra o nome novo").toBe("Lar");
  });

  it("deleting ONE area does not touch ANOTHER section's link (surgical scrub)", async () => {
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
    // the sections stay intact (same ids, same labels)
    expect(src.config.sections).toEqual(
      expect.arrayContaining([
        { id: casaId, label: "Casa" },
        { id: trabalhoId, label: "Trabalho" },
      ]),
    );
  });
});
