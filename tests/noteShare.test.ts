// tests/noteShare.test.ts: CONTRACT §9 of Notebook PAGE/FOLDER sharing (#6).
//
// The Notebook (note_pages) holds the app's most intimate data: a personal diary. D1 has no row-level security: the
// scope belongs to the code (noteAccess). These tests prove the contract by speaking real HTTP with the Worker on
// an ephemeral D1: whoever has no access gets NOT FOUND (someone else's page never leaks content or confirms that
// it exists); the member sees the shared BRANCH and edits CONTENT, but does not restructure the owner's tree; and
// sharing a FOLDER takes the subtree along, while sharing a PAGE does not open its siblings.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

// --- flow helpers ---
async function mkNode(
  owner: TestUser,
  kind: "folder" | "page",
  title: string,
  parent_id: string | null = null,
  body = "",
) {
  const r = await h.request(owner.token, "POST", "/api/writing", { kind, title, parent_id, body });
  expect(r.status, `criar ${kind} "${title}"`).toBe(201);
  return r.json.page.id as string;
}
async function invite(ownerToken: string, nodeId: string) {
  return h.request(ownerToken, "POST", `/api/writing/${nodeId}/invite`);
}
async function accept(token: string, inviteToken: string) {
  return h.request(token, "POST", `/api/invites/${inviteToken}/accept`);
}
async function tree(token: string) {
  const r = await h.request(token, "GET", "/api/writing");
  expect(r.status).toBe(200);
  return r.json.pages as any[];
}
const find = (pages: any[], id: string) => pages.find((p) => p.id === id);

/** Owner + shared folder (with 1 page inside) + 1 member already in. */
async function sharedFolderFixture() {
  const owner = await h.createUser("Dona");
  const member = await h.createUser("Convidado");
  const folder = await mkNode(owner, "folder", "Nossa casa");
  const page = await mkNode(owner, "page", "Compras da semana", folder, "leite, pão");
  const inv = await invite(owner.token, folder);
  expect(inv.status).toBe(201);
  const joined = await accept(member.token, inv.json.token);
  expect(joined.status).toBe(201);
  return { owner, member, folder, page, token: inv.json.token as string };
}

// =====================================================================================
describe("§9 · a stranger never sees or touches someone else's shared branch", () => {
  it("A's folder+page are invisible to a stranger C (not_found, without leaking)", async () => {
    const { folder, page } = await sharedFolderFixture();
    const c = await h.createUser("Estranho");

    // do not appear in their tree
    const t = await tree(c.token);
    expect(find(t, folder)).toBeUndefined();
    expect(find(t, page)).toBeUndefined();
    // does not read members, edit, delete or invite
    expect((await h.request(c.token, "GET", `/api/writing/${folder}/members`)).status).toBe(404);
    expect((await h.request(c.token, "PATCH", `/api/writing/${page}`, { body: "hack" })).status).toBe(404);
    expect((await h.request(c.token, "DELETE", `/api/writing/${page}`)).status).toBe(404);
    expect((await h.request(c.token, "POST", `/api/writing/${folder}/invite`)).status).toBe(404);
  });

  it("a NON-shared Notebook is invisible across accounts", async () => {
    const a = await h.createUser("A");
    const b = await h.createUser("B");
    const secret = await mkNode(a, "page", "Diário", null, "medo secreto");

    expect(find(await tree(b.token), secret)).toBeUndefined();
    expect((await h.request(b.token, "PATCH", `/api/writing/${secret}`, { body: "x" })).status).toBe(404);
    expect((await h.request(b.token, "DELETE", `/api/writing/${secret}`)).status).toBe(404);
    // A still sees their own, without shared_role
    const mine = find(await tree(a.token), secret);
    expect(mine).toBeDefined();
    expect(mine.shared_role).toBeUndefined();
  });

  it("MY page with guests comes back marked (shared_role='owner'): the column needs to know", async () => {
    const { owner, folder, page } = await sharedFolderFixture();
    const t = await tree(owner.token);
    // the root that I shared gets the mark; what is INSIDE it does not (the mark belongs to the branch, not the
    // subtree, otherwise the column would fill with repeated signals)
    expect(find(t, folder).shared_role).toBe("owner");
    expect(find(t, page).shared_role).toBeUndefined();
    // and it is still truly mine: no shared_root (that is the branch of ANOTHER account)
    expect(find(t, folder).shared_root).toBeUndefined();
  });
});

// =====================================================================================
describe("member · sees the branch and edits CONTENT, not the owner's STRUCTURE", () => {
  it("sees the shared folder (shared_root) and the page inside, and edits the body", async () => {
    const { owner, member, folder, page } = await sharedFolderFixture();
    const t = await tree(member.token);

    const f = find(t, folder);
    expect(f).toBeDefined();
    expect(f.shared_role).toBe("member");
    expect(f.shared_root).toBe(true); // is the branch root → "Shared with me"
    const p = find(t, page);
    expect(p).toBeDefined();
    expect(p.shared_role).toBe("member");
    expect(p.shared_root).toBeUndefined(); // descendant, not root

    // edits the CONTENT of the branch page
    const edit = await h.request(member.token, "PATCH", `/api/writing/${page}`, { body: "leite, pão, ovos" });
    expect(edit.status).toBe(200);
    // the owner sees the edit
    const ownerSees = find(await tree(owner.token), page);
    expect(ownerSees?.body).toBe("leite, pão, ovos");
  });

  it("member does NOT move, reorder or delete the owner's node (403), and does NOT delete the root", async () => {
    const { member, folder, page } = await sharedFolderFixture();
    // moving the owner's node → forbidden
    expect((await h.request(member.token, "PATCH", `/api/writing/${page}`, { parent_id: null })).status).toBe(403);
    // reorder → forbidden
    expect((await h.request(member.token, "PATCH", `/api/writing/${page}`, { position: 5 })).status).toBe(403);
    // deleting the owner's page → forbidden
    expect((await h.request(member.token, "DELETE", `/api/writing/${page}`)).status).toBe(403);
    // deleting the shared root folder → forbidden (the member "leaves", does not destroy)
    expect((await h.request(member.token, "DELETE", `/api/writing/${folder}`)).status).toBe(403);
  });

  it("member CREATES a page inside the branch: it is born in the OWNER's space and both see it", async () => {
    const { owner, member, folder } = await sharedFolderFixture();

    // adding an item to the routine the two share is ordinary use, not structure management
    const nova = await h.request(member.token, "POST", "/api/writing", {
      kind: "page",
      parent_id: folder,
      title: "Feira",
      body: "tomate, alface",
    });
    expect(nova.status).toBe(201);
    expect(nova.json.page.shared_role).toBe("member"); // already comes back marked as part of the branch

    const id = nova.json.page.id as string;
    // the OWNER sees the page in their tree, with the content the guest wrote
    const doDono = find(await tree(owner.token), id);
    expect(doDono).toBeDefined();
    expect(doDono.title).toBe("Feira");
    expect(doDono.body).toBe("tomate, alface");
    // and the guest keeps seeing it as a shared branch (it did not become a loose page of theirs)
    const doMembro = find(await tree(member.token), id);
    expect(doMembro.shared_role).toBe("member");
    expect(doMembro.parent_id).toBe(folder);
  });

  it("member DELETES what they created (0042), but not after it gets a child", async () => {
    const { owner, member, folder } = await sharedFolderFixture();

    const nova = await h.request(member.token, "POST", "/api/writing", {
      kind: "page",
      parent_id: folder,
      title: "Feira",
    });
    const id = nova.json.page.id as string;
    expect(nova.json.page.shared_mine).toBe(true); // already comes back authorizing the trash on screen

    // the OWNER hangs a page INSIDE the one the guest created → deleting would cascade their text
    const dentro = await mkNode(owner, "page", "Lista do mês", id, "arroz");
    expect((await h.request(member.token, "DELETE", `/api/writing/${id}`)).status).toBe(403);
    // the owner removes theirs; now the guest undoes their own creation
    expect((await h.request(owner.token, "DELETE", `/api/writing/${dentro}`)).status).toBe(200);
    expect((await h.request(member.token, "DELETE", `/api/writing/${id}`)).status).toBe(200);
    expect(find(await tree(owner.token), id)).toBeUndefined(); // gone for the owner too
  });

  it("member does NOT create outside the branch: a parent from another account without access → 422", async () => {
    const { member } = await sharedFolderFixture();
    // an owner's page that is NOT in the shared branch
    const outro = await h.createUser("Estranha");
    const alheia = await h.request(outro.token, "POST", "/api/writing", { kind: "page", title: "Cofre" });
    expect(alheia.status).toBe(201);

    const tentativa = await h.request(member.token, "POST", "/api/writing", {
      kind: "page",
      parent_id: alheia.json.page.id,
      title: "invasão",
    });
    expect(tentativa.status).toBe(422);
    expect(tentativa.json).toEqual({ error: "invalid_parent" });
  });

  it("member does NOT manage invitations/members (only the owner)", async () => {
    const { member, folder } = await sharedFolderFixture();
    expect((await h.request(member.token, "POST", `/api/writing/${folder}/invite`)).status).toBe(404);
    expect((await h.request(member.token, "GET", `/api/writing/${folder}/invite`)).status).toBe(404);
    // but DOES see the members (has access to the branch)
    const mem = await h.request(member.token, "GET", `/api/writing/${folder}/members`);
    expect(mem.status).toBe(200);
    expect(mem.json.members.length).toBe(2);
    expect(mem.json.members.every((m: any) => !("email" in m))).toBe(true); // never email
  });
});

// =====================================================================================
describe("sharing granularity · a folder takes the subtree; a page does not open its siblings", () => {
  it("sharing a PAGE does not expose the siblings or the parent folder", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amigo");
    const folder = await mkNode(owner, "folder", "Projetos");
    const shared = await mkNode(owner, "page", "Aberta", folder, "ok");
    const sibling = await mkNode(owner, "page", "Privada", folder, "segredo");

    const inv = await invite(owner.token, shared);
    await accept(member.token, inv.json.token);

    const t = await tree(member.token);
    expect(find(t, shared)).toBeDefined(); // sees the shared page
    expect(find(t, folder)).toBeUndefined(); // does NOT see the parent folder
    expect(find(t, sibling)).toBeUndefined(); // does NOT see the sibling
    // and does not reach the sibling directly
    expect((await h.request(member.token, "PATCH", `/api/writing/${sibling}`, { body: "x" })).status).toBe(404);
  });

  it("sharing a FOLDER takes along a subpage created AFTER the invitation", async () => {
    const { owner, member, folder } = await sharedFolderFixture();
    const late = await mkNode(owner, "page", "Adicionada depois", folder, "nova");
    const t = await tree(member.token);
    expect(find(t, late)).toBeDefined(); // the branch is dynamic (recursive subtree)
    expect(find(t, late).shared_role).toBe("member");
  });
});

// =====================================================================================
describe("invitation · idempotent, unified with /convite, and the member can LEAVE", () => {
  it("accepting 2x does not duplicate; the owner accepting their own is a no-op; target = /writing", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amigo");
    const folder = await mkNode(owner, "folder", "Casa");
    const inv = await invite(owner.token, folder);

    const first = await accept(member.token, inv.json.token);
    expect(first.status).toBe(201);
    expect(first.json.joined).toBe(true);
    expect(first.json.target).toBe("/writing");
    const again = await accept(member.token, inv.json.token);
    expect(again.json.joined).toBe(false); // idempotente
    const ownerAccept = await accept(owner.token, inv.json.token);
    expect(ownerAccept.json.joined).toBe(false); // the owner does not become a member of themselves

    // the unified preview (/invites/:token) resolves the Notebook invitation with a target
    const prev = await h.request(member.token, "GET", `/api/invites/${inv.json.token}`);
    expect(prev.status).toBe(200);
    expect(prev.json.invite.target).toBe("/writing");
    expect(prev.json.invite.already).toBe(true);
  });

  it("a member who LEAVES loses access immediately (not_found afterwards)", async () => {
    const { member, folder, page } = await sharedFolderFixture();
    // leaves (removes their own membership)
    const leave = await h.request(member.token, "DELETE", `/api/writing/${folder}/members/${member.id}`);
    expect(leave.status).toBe(200);
    // now the branch is gone and they no longer reach the page
    expect(find(await tree(member.token), folder)).toBeUndefined();
    expect((await h.request(member.token, "PATCH", `/api/writing/${page}`, { body: "x" })).status).toBe(404);
  });

  it("forged/expired token → invite_invalid, without leaking", async () => {
    const stranger = await h.createUser("X");
    const prev = await h.request(stranger.token, "GET", "/api/invites/naoexisteforjado");
    expect(prev.status).toBe(404);
    expect(prev.json.error).toBe("invite_invalid");
    const acc = await accept(stranger.token, "naoexisteforjado");
    expect(acc.status).toBe(404);
  });
});
