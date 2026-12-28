// tests/share.test.ts: CONTRACT of source sharing between accounts (phase 1).
//
// The reason this step exists: to prove CONTRACT §9 (D1 has no row-level security; the scope belongs to the code)
// in the shared world. Each test speaks real HTTP with the Worker on an ephemeral D1 (tests/helpers/worker.ts):
// auth middleware + sourceAccess + queries exactly as in production. Golden rule: whoever has no access gets NOT
// FOUND. Someone else's source never leaks content or even confirms that it exists.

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
async function newList(owner: TestUser, title = "Compras") {
  const r = await h.request(owner.token, "POST", "/api/sources", { type: "list", title });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}
async function invite(ownerToken: string, sid: string) {
  return h.request(ownerToken, "POST", `/api/sources/${sid}/invite`);
}
async function accept(token: string, inviteToken: string) {
  return h.request(token, "POST", `/api/invites/${inviteToken}/accept`);
}
async function getSources(token: string) {
  const r = await h.request(token, "GET", "/api/sources?include_retired=1");
  expect(r.status).toBe(200);
  return r.json.sources as any[];
}
function findSource(sources: any[], sid: string) {
  return sources.find((s) => s.id === sid);
}
// list = 'date' granularity → key `${sourceId}|${data}|${itemId}` (shared/keys.ts).
const doneKey = (sid: string, itemId: string, date = "2026-07-06") => `${sid}|${date}|${itemId}`;

/** Sets up owner + shared list + 1 member already in. Returns the ids/tokens. */
async function sharedFixture() {
  const owner = await h.createUser("Dona");
  const member = await h.createUser("Convidado");
  const sid = await newList(owner);
  const inv = await invite(owner.token, sid);
  expect(inv.status).toBe(201);
  const joined = await accept(member.token, inv.json.token);
  expect(joined.status).toBe(201);
  return { owner, member, sid, token: inv.json.token as string };
}

// =====================================================================================
describe("§9 · a non-member never sees or touches someone else's shared source", () => {
  it("A's source and items are invisible to a stranger C (not_found, without leaking)", async () => {
    const { sid } = await sharedFixture();
    const stranger = await h.createUser("Estranho");

    // does not appear in their list
    expect(findSource(await getSources(stranger.token), sid)).toBeUndefined();
    // cannot read members, add an item or check
    expect((await h.request(stranger.token, "GET", `/api/sources/${sid}/members`)).status).toBe(404);
    expect((await h.request(stranger.token, "POST", `/api/sources/${sid}/items`, { title: "x" })).status).toBe(404);
    expect(
      (await h.request(stranger.token, "POST", "/api/completion/toggle", { source_key: doneKey(sid, "i"), done: true }))
        .status,
    ).toBe(404);
  });

  it("NON-shared sources remain invisible across accounts", async () => {
    const a = await h.createUser("A");
    const b = await h.createUser("B");
    const privado = await newList(a, "Diário privado");
    await h.request(a.token, "POST", `/api/sources/${privado}/items`, { title: "segredo" });

    // B does not see A's source and does not reach its items/checks
    expect(findSource(await getSources(b.token), privado)).toBeUndefined();
    expect((await h.request(b.token, "PATCH", `/api/sources/${privado}`, { title: "hack" })).status).toBe(404);
    expect((await h.request(b.token, "DELETE", `/api/sources/${privado}`)).status).toBe(404);
    // A still sees their own, without shared_role (it is not shared)
    const mine = findSource(await getSources(a.token), privado);
    expect(mine).toBeDefined();
    expect(mine.shared_role).toBeUndefined();
  });
});

// =====================================================================================
describe("member · sees the source and does item + check CRUD", () => {
  it("sees the shared source (shared_role=member, user_id=owner) and its items", async () => {
    const { owner, member, sid } = await sharedFixture();
    await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "leite" });

    const src = findSource(await getSources(member.token), sid);
    expect(src).toBeDefined();
    expect(src.shared_role).toBe("member");
    expect(src.user_id).toBe(owner.id); // the source belongs to Home: the owner is still the owner
    expect(src.items.map((i: any) => i.title)).toContain("leite");
  });

  it("adds, edits and deletes an item in the shared source", async () => {
    const { member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "pão" });
    expect(add.status).toBe(201);
    const itemId = add.json.item.id;

    const patch = await h.request(member.token, "PATCH", `/api/sources/${sid}/items/${itemId}`, {
      title: "pão integral",
    });
    expect(patch.status).toBe(200);
    expect(patch.json.item.title).toBe("pão integral");

    const del = await h.request(member.token, "DELETE", `/api/sources/${sid}/items/${itemId}`);
    expect(del.status).toBe(200);
    const src = findSource(await getSources(member.token), sid);
    expect(src.items.find((i: any) => i.id === itemId)).toBeUndefined();
  });

  it("checks and unchecks; the check is COMMON state (the owner unchecks what the member checked)", async () => {
    const { owner, member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "ovos" });
    const key = doneKey(sid, add.json.item.id);

    // member checks
    expect(
      (await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);
    // the owner sees it checked
    let done = await h.request(owner.token, "GET", "/api/completion");
    expect(done.json.done_keys).toContain(key);
    // the owner unchecks the member's check (shared state)
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: false })).status,
    ).toBe(200);
    done = await h.request(member.token, "GET", "/api/completion");
    expect(done.json.done_keys).not.toContain(key);
  });
});

// =====================================================================================
describe("who checked · the check's author is exposed (id) on the shared source", () => {
  it("done_keys.authors[key] = who checked last; disappears on a personal source", async () => {
    const { owner, member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "café" });
    const key = doneKey(sid, add.json.item.id);
    await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true });

    // owner and member see the AUTHOR (the member)
    const asOwner = await h.request(owner.token, "GET", "/api/completion");
    const asMember = await h.request(member.token, "GET", "/api/completion");
    expect(asOwner.json.authors[key]).toBe(member.id);
    expect(asMember.json.authors[key]).toBe(member.id);

    // the owner's PERSONAL source: the check does not expose an author (it is always themselves)
    const personal = await newList(owner, "Só minha");
    const pAdd = await h.request(owner.token, "POST", `/api/sources/${personal}/items`, { title: "z" });
    const pKey = doneKey(personal, pAdd.json.item.id);
    await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: pKey, done: true });
    const after = await h.request(owner.token, "GET", "/api/completion");
    expect(after.json.done_keys).toContain(pKey);
    expect(after.json.authors[pKey]).toBeUndefined();
  });
});

// =====================================================================================
describe("roles · what the member CANNOT do", () => {
  it("does not delete the source, rename/reconfigure or manage the link", async () => {
    const { member, sid } = await sharedFixture();
    expect((await h.request(member.token, "DELETE", `/api/sources/${sid}`)).status).toBe(404);
    expect((await h.request(member.token, "PATCH", `/api/sources/${sid}`, { title: "Renomeada" })).status).toBe(404);
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/invite`)).status).toBe(404);
    expect((await h.request(member.token, "DELETE", `/api/sources/${sid}/invite`)).status).toBe(404);
  });

  it("does not remove ANOTHER member (only the owner manages); can only leave on their own", async () => {
    const { owner, member, sid } = await sharedFixture();
    const other = await h.createUser("Outro");
    const inv = await invite(owner.token, sid);
    await accept(other.token, inv.json.token);

    // member trying to remove the 'other' → not_found
    expect((await h.request(member.token, "DELETE", `/api/sources/${sid}/members/${other.id}`)).status).toBe(404);
    // 'other' still has access
    expect(findSource(await getSources(other.token), sid)).toBeDefined();
  });

  it("does not become owner: the source keeps the owner's user_id even after the member changes things", async () => {
    const { owner, member, sid } = await sharedFixture();
    await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "mexe" });
    const row = await h.db.prepare("SELECT user_id FROM sources WHERE id = ?1").bind(sid).first<{ user_id: string }>();
    expect(row!.user_id).toBe(owner.id);
  });
});

// =====================================================================================
describe("created_by · item authorship", () => {
  it("an item created by a member stores created_by=member and user_id=owner", async () => {
    const { owner, member, sid } = await sharedFixture();
    const add = await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "manteiga" });
    expect(add.json.item.created_by).toBe(member.id);
    expect(add.json.item.user_id).toBe(owner.id);

    // confirmed in the database
    const row = await h.db
      .prepare("SELECT user_id, created_by FROM source_items WHERE id = ?1")
      .bind(add.json.item.id)
      .first<{ user_id: string; created_by: string }>();
    expect(row!.user_id).toBe(owner.id);
    expect(row!.created_by).toBe(member.id);
  });
});

// =====================================================================================
describe("a removed member loses access AT ONCE", () => {
  it("owner removes the member → the removed one's next query is not_found", async () => {
    const { owner, member, sid } = await sharedFixture();
    // before: sees it
    expect(findSource(await getSources(member.token), sid)).toBeDefined();

    const removed = await h.request(owner.token, "DELETE", `/api/sources/${sid}/members/${member.id}`);
    expect(removed.status).toBe(200);

    // after: gone from the list and every action becomes not_found
    expect(findSource(await getSources(member.token), sid)).toBeUndefined();
    expect((await h.request(member.token, "POST", `/api/sources/${sid}/items`, { title: "x" })).status).toBe(404);
    expect(
      (await h.request(member.token, "POST", "/api/completion/toggle", { source_key: doneKey(sid, "i"), done: true }))
        .status,
    ).toBe(404);
  });

  it("the member leaves on their own (self-leave) and loses access", async () => {
    const { member, sid } = await sharedFixture();
    const left = await h.request(member.token, "DELETE", `/api/sources/${sid}/members/${member.id}`);
    expect(left.status).toBe(200);
    expect(findSource(await getSources(member.token), sid)).toBeUndefined();
  });
});

// =====================================================================================
describe("convite · token controla a entrada", () => {
  it("a valid token adds; accepting again is idempotent (does not duplicate)", async () => {
    const owner = await h.createUser("Anfitriã");
    const guest = await h.createUser("Visita");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);

    const first = await accept(guest.token, inv.json.token);
    expect(first.status).toBe(201);
    expect(first.json.joined).toBe(true);
    const again = await accept(guest.token, inv.json.token);
    expect(again.json.joined).toBe(false); // idempotente

    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1 AND user_id = ?2")
      .bind(sid, guest.id)
      .first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("two concurrent accepts by the same person return creation and no-op, without 500", async () => {
    const owner = await h.createUser("Anfitriã concorrente");
    const guest = await h.createUser("Visita concorrente");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);

    const results = await Promise.all([accept(guest.token, inv.json.token), accept(guest.token, inv.json.token)]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(results.map((result) => result.json.joined).sort()).toEqual([false, true]);
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1 AND user_id = ?2")
      .bind(sid, guest.id)
      .first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it("expired token → rejected (invite_invalid)", async () => {
    const owner = await h.createUser("O");
    const guest = await h.createUser("G");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);
    // ages the invitation directly in the database
    await h.db
      .prepare("UPDATE share_invites SET expires_at = ?2 WHERE token = ?1")
      .bind(inv.json.token, "2000-01-01T00:00:00.000Z")
      .run();

    const r = await accept(guest.token, inv.json.token);
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("invite_invalid");
  });

  it("revoked link → refused; recreating revokes the previous one (1 live link per source)", async () => {
    const owner = await h.createUser("O2");
    const guest = await h.createUser("G2");
    const sid = await newList(owner);
    const inv1 = await invite(owner.token, sid);

    // recreate: the old token dies
    const inv2 = await invite(owner.token, sid);
    expect(inv2.json.token).not.toBe(inv1.json.token);
    expect((await accept(guest.token, inv1.json.token)).status).toBe(404);

    // revoking the current one: also refuses
    expect((await h.request(owner.token, "DELETE", `/api/sources/${sid}/invite`)).status).toBe(200);
    expect((await accept(guest.token, inv2.json.token)).status).toBe(404);
    const live = await h.db
      .prepare("SELECT COUNT(*) AS n FROM share_invites WHERE source_id = ?1")
      .bind(sid)
      .first<{ n: number }>();
    expect(live!.n).toBe(0);
  });

  it("without a valid token you cannot add yourself to someone else's source", async () => {
    const owner = await h.createUser("Dono3");
    const intruso = await h.createUser("Intruso");
    const sid = await newList(owner);
    // made-up token
    expect((await accept(intruso.token, "tokeninventado0000000000000000000000")).status).toBe(404);
    // and still has no access
    expect(findSource(await getSources(intruso.token), sid)).toBeUndefined();
    const n = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1")
      .bind(sid)
      .first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it("only a shareable type generates a link (phase 1: 'list' and 'shopping'); others → not_shareable", async () => {
    const owner = await h.createUser("Dono4");

    // 'shopping' (shopping list) generates a link: it was added to SHAREABLE_TYPES in phase 1.
    const shop = await h.request(owner.token, "POST", "/api/sources", { type: "shopping", title: "Mercado" });
    const shopInv = await h.request(owner.token, "POST", `/api/sources/${shop.json.source.id}/invite`);
    expect(shopInv.status).toBe(201);
    expect(typeof shopInv.json.token).toBe("string");

    // only rhythm and picker refuse with not_shareable: personal singletons (skeleton of the day / NOW pool).
    for (const type of ["rhythm", "picker"] as const) {
      const r = await h.request(owner.token, "POST", "/api/sources", { type, title: `X-${type}` });
      const inv = await h.request(owner.token, "POST", `/api/sources/${r.json.source.id}/invite`);
      expect(inv.status).toBe(422);
      expect(inv.json.error).toBe("not_shareable");
    }
  });

  it("accepting/previewing an invitation requires a session (closes the growth loop)", async () => {
    const owner = await h.createUser("Dono5");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);
    expect((await h.request(null, "POST", `/api/invites/${inv.json.token}/accept`)).status).toBe(401);
    expect((await h.request(null, "GET", `/api/invites/${inv.json.token}`)).status).toBe(401);
  });
});

// =====================================================================================
describe("invitation · PUBLIC preview validates the token before sign-up (finding #24)", () => {
  it("valid token WITHOUT session → list name + who invites (never email)", async () => {
    const owner = await h.createUser("Anfitriã");
    const sid = await newList(owner, "Feira da semana");
    const inv = await invite(owner.token, sid);

    // logged out (token null): the public preview answers 200 with the invitation data
    const r = await h.request(null, "GET", `/api/invite-preview/${inv.json.token}`);
    expect(r.status).toBe(200);
    expect(r.json.invite.title).toBe("Feira da semana"); // name of the list, verbatim
    expect(r.json.invite.owner_name).toBe("Anfitriã"); // display_name of the inviter
    // privacy: NEVER exposes email or id
    expect(JSON.stringify(r.json)).not.toContain("@");
    expect(r.json.invite.source_id).toBeUndefined();
  });

  it("forged token → invite_invalid (logged out does not become a sign-up funnel)", async () => {
    const r = await h.request(null, "GET", "/api/invite-preview/tokeninventado000000000000000000");
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("invite_invalid");
  });

  it("expired token → invite_invalid", async () => {
    const owner = await h.createUser("O6");
    const sid = await newList(owner);
    const inv = await invite(owner.token, sid);
    await h.db
      .prepare("UPDATE share_invites SET expires_at = ?2 WHERE token = ?1")
      .bind(inv.json.token, "2000-01-01T00:00:00.000Z")
      .run();
    const r = await h.request(null, "GET", `/api/invite-preview/${inv.json.token}`);
    expect(r.status).toBe(404);
    expect(r.json.error).toBe("invite_invalid");
  });
});

// =====================================================================================
describe("members · the list exposes name, never email", () => {
  it("owner and member appear with display_name and role; me marks one's own", async () => {
    const { owner, member, sid } = await sharedFixture();
    const r = await h.request(member.token, "GET", `/api/sources/${sid}/members`);
    expect(r.status).toBe(200);
    const members = r.json.members as any[];
    const ownerRow = members.find((m) => m.user_id === owner.id);
    const memberRow = members.find((m) => m.user_id === member.id);
    expect(ownerRow.role).toBe("owner");
    expect(memberRow.role).toBe("editor");
    expect(memberRow.me).toBe(true);
    // privacy: no email field
    for (const m of members) expect(m).not.toHaveProperty("email");
    expect(ownerRow.name).toBe("Dona");
  });
});

// Shared Home (cycle), the request of a couple who share a house: both see and check the same routine. The access
// layer is the SAME as the list (sourceAccess), so we prove the contract for cycle.
describe("Shared Home (cycle) · a couple shares the house routine", () => {
  async function newCycle(owner: TestUser) {
    const r = await h.request(owner.token, "POST", "/api/sources", {
      type: "cycle",
      title: "A casa",
      config: { cycle_weeks: 4 },
    });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, {
      title: "Louça",
      payload: { freq: "diaria", dow: [] },
    });
    expect(it.status).toBe(201);
    return { sid, itemId: it.json.item.id as string };
  }

  it("owner shares Home; the member joins, SEES the items and checks, and both see the check", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Namorada");
    const { sid, itemId } = await newCycle(owner);
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);

    // the member sees Home and the item (via source_members)
    const shared = findSource(await getSources(member.token), sid);
    expect(shared).toBeTruthy();
    expect(shared.items.some((i: any) => i.id === itemId)).toBe(true);

    // the member checks "Louça" today; the check counts for BOTH (same source_key, sourceAccess)
    const key = doneKey(sid, itemId);
    const mark = await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(mark.status).toBe(200);
    for (const tok of [owner.token, member.token]) {
      const done = await h.request(tok, "GET", "/api/completion?scope_prefix=");
      expect(done.json.done_keys as string[]).toContain(key);
    }
  });

  it("§9 · a stranger neither sees nor checks someone else's shared Home", async () => {
    const owner = await h.createUser("Dono");
    const stranger = await h.createUser("Estranho");
    const { sid, itemId } = await newCycle(owner);
    await invite(owner.token, sid); // shared, but the stranger is not a member

    // does not appear in the stranger's sources
    expect(findSource(await getSources(stranger.token), sid)).toBeFalsy();
    // and checking falls into not_found (never confirms that it exists)
    const mark = await h.request(stranger.token, "POST", "/api/completion/toggle", {
      source_key: doneKey(sid, itemId),
      done: true,
    });
    expect(mark.status).toBe(404);
  });
});

// PER-ITEM shareable types (planner/reading_list/workout) + item_flags as COMMON state. The flag (reading
// "rereading", workout load) is no longer owner-only (migration 0010 + sourceAccess).
describe("per-item sharing · planner/reading_list/workout + common flags", () => {
  async function newShared(owner: TestUser, member: TestUser, type: string, title: string) {
    const r = await h.request(owner.token, "POST", "/api/sources", { type, title });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);
    return sid;
  }

  it("planner, reading_list, workout and tasks are shareable (the invitation goes through)", async () => {
    const owner = await h.createUser("Dono");
    for (const type of ["planner", "reading_list", "workout", "tasks"]) {
      const r = await h.request(owner.token, "POST", "/api/sources", { type, title: "X" });
      const inv = await invite(owner.token, r.json.source.id);
      expect(inv.status, `${type} deveria ser compartilhável`).toBe(201);
    }
  });

  it("the member SETS and READS a common flag (reading 'relendo'); the owner sees it; a stranger does not", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amiga");
    const stranger = await h.createUser("Estranho");
    const sid = await newShared(owner, member, "reading_list", "Estante");
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "Duna", kind: "book" });
    const itemId = it.json.item.id as string;
    const key = `${sid}|${itemId}|${itemId}`; // reading_list: occ = itemId (identity)

    // o MEMBRO marca "relendo" (highlight) — antes era owner-only (422)
    const set = await h.request(member.token, "POST", "/api/completion/flag", {
      source_key: key,
      flag: "highlight",
      value: "1",
    });
    expect(set.status).toBe(200);

    // owner AND member read the flag (common state)
    for (const tok of [owner.token, member.token]) {
      const got = await h.request(tok, "GET", `/api/completion/flags?source_id=${sid}`);
      expect(got.status).toBe(200);
      expect((got.json.flags as any[]).some((f) => f.source_key === key && f.flag === "highlight")).toBe(true);
    }

    // §9: a stranger does not read the flags (empty) and cannot set them (unknown_source)
    const strangerFlags = await h.request(stranger.token, "GET", `/api/completion/flags?source_id=${sid}`);
    expect((strangerFlags.json.flags as any[]).length).toBe(0);
    const strangerSet = await h.request(stranger.token, "POST", "/api/completion/flag", {
      source_key: key,
      flag: "highlight",
      value: "1",
    });
    expect(strangerSet.status).toBe(422);
  });

  it("the member CLEARS a flag the owner set (it is common, not locked to whoever set it)", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amiga");
    const sid = await newShared(owner, member, "reading_list", "Estante");
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "Livro", kind: "book" });
    const key = `${sid}|${it.json.item.id}|${it.json.item.id}`;
    // the owner sets, the member clears
    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);
    expect(
      (
        await h.request(member.token, "POST", "/api/completion/flag", {
          source_key: key,
          flag: "highlight",
          value: null,
        })
      ).status,
    ).toBe(200);
    const got = await h.request(owner.token, "GET", `/api/completion/flags?source_id=${sid}`);
    expect((got.json.flags as any[]).length).toBe(0);
  });
});

// Shared CALENDAR: events live in their own table (agenda_events); the scope now resolves the OWNER via
// sourceAccess. Proof: the member reads and creates events; a stranger is blocked.
describe("Shared Calendar · scope by owner via sourceAccess", () => {
  async function sharedCalendar() {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Par");
    const r = await h.request(owner.token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);
    return { owner, member, sid };
  }
  const RANGE = "from=2026-07-01&to=2026-07-31";

  it("the member READS the owner's event and CREATES one the owner sees; both in the same calendar", async () => {
    const { owner, member, sid } = await sharedCalendar();
    // the owner creates an event
    const ev = await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Consulta",
      date: "2026-07-10",
      start_time: "15:00",
      end_time: "16:00",
    });
    expect(ev.status).toBe(201);
    // the member reads
    const memberSees = await h.request(member.token, "GET", `/api/agenda?source_id=${sid}&${RANGE}`);
    expect(memberSees.status).toBe(200);
    expect((memberSees.json.occurrences as any[]).some((o) => o.title === "Consulta")).toBe(true);
    // the member creates; the owner sees
    const ev2 = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Cinema",
      date: "2026-07-12",
      start_time: "20:00",
      end_time: "22:00",
    });
    expect(ev2.status).toBe(201);
    const ownerSees = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&${RANGE}`);
    expect((ownerSees.json.occurrences as any[]).some((o) => o.title === "Cinema")).toBe(true);
  });

  it("an event with a time zone preserves the same instant for international participants", async () => {
    const { owner, member, sid } = await sharedCalendar();
    await h.request(owner.token, "PATCH", "/api/auth/me", { time_zone: "Europe/London" });
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "Australia/Melbourne" });

    const created = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Friends call",
      date: "2026-08-14",
      start_time: "20:00",
      end_time: "20:20",
      time_zone: "Australia/Melbourne",
    });
    expect(created.status).toBe(201);

    const melbourne = await h.request(
      member.token,
      "GET",
      `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`,
    );
    const london = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`);
    // Someone living in the event's time zone reads the stored time and gets no projection at all (nothing moved);
    // someone in London gets one. The projection is what tells the screen "this reading is shifted".
    expect(melbourne.json.occurrences[0].viewer_start_time).toBeUndefined();
    expect(melbourne.json.occurrences[0].start_time).toBe("20:00");
    expect(london.json.occurrences[0]).toMatchObject({ viewer_date: "2026-08-14", viewer_start_time: "11:00" });
  });

  // THE TRAVEL LENS. `viewer_tz` projects the reading into another time zone and writes NOTHING: the account keeps
  // its home time zone, which decides the 8h of the reminder cron. Reading from Lisbon must not change the time the
  // email rings.
  it("viewer_tz projects the calendar into another time zone without touching the account's time zone", async () => {
    const { member, sid } = await sharedCalendar();
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "America/Sao_Paulo" });
    const created = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Reunião",
      date: "2026-08-14",
      start_time: "14:00",
      end_time: "15:00",
      time_zone: "America/Sao_Paulo",
    });
    expect(created.status).toBe(201);

    // Without a lens the account's time zone is the event's, so NOTHING moves and the projection does not come. The
    // presence of `viewer_*` means "this reading is shifted", and the screen uses exactly that to decide whether to
    // print the event's time zone under the title. Sending the projection when it is equal made every ordinary
    // event show "America/Sao_Paulo" for no reason.
    const semLente = await h.request(member.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`);
    expect(semLente.json.occurrences[0].viewer_start_time).toBeUndefined();
    expect(semLente.json.occurrences[0].start_time).toBe("14:00");

    const deLisboa = await h.request(
      member.token,
      "GET",
      `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14&viewer_tz=Europe%2FLisbon`,
    );
    // 14:00 in São Paulo (UTC-3) is 18:00 in Lisbon (UTC+1 in European summer)
    expect(deLisboa.json.occurrences[0]).toMatchObject({ viewer_date: "2026-08-14", viewer_start_time: "18:00" });
    // the STORED time does not move: recurrence, editing and source_key depend on it (CONTRACTS §7)
    expect(deLisboa.json.occurrences[0].start_time).toBe("14:00");

    // and the account stays in São Paulo: the lens is reading, not writing
    const eu = await h.request(member.token, "GET", "/api/auth/me");
    expect(eu.json.user.time_zone).toBe("America/Sao_Paulo");
  });

  it("an invalid viewer_tz is silently ignored: a crooked lens does not stop the calendar from opening", async () => {
    const { member, sid } = await sharedCalendar();
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "America/Sao_Paulo" });
    await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Reunião",
      date: "2026-08-14",
      start_time: "14:00",
      time_zone: "America/Sao_Paulo",
    });
    const torto = await h.request(
      member.token,
      "GET",
      `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14&viewer_tz=Nao%2FExiste`,
    );
    expect(torto.status).toBe(200);
    expect(torto.json.occurrences[0].start_time).toBe("14:00");
  });

  it("a legacy event without a time zone stays as wall-clock time", async () => {
    const { owner, member, sid } = await sharedCalendar();
    await h.request(owner.token, "PATCH", "/api/auth/me", { time_zone: "Europe/London" });
    await h.request(member.token, "PATCH", "/api/auth/me", { time_zone: "Australia/Melbourne" });
    const created = await h.request(member.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Legacy wall time",
      date: "2026-08-14",
      start_time: "20:00",
      time_zone: null,
    });
    await h.db.prepare("UPDATE agenda_events SET time_zone = NULL WHERE id = ?1").bind(created.json.event.id).run();
    const london = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-14&to=2026-08-14`);
    expect(london.json.occurrences[0]).toMatchObject({ start_time: "20:00", time_zone: null });
    expect(london.json.occurrences[0].viewer_start_time).toBeUndefined();
  });

  it("an account without a time zone does not turn a new event into UTC when it declares the time zone later", async () => {
    const { owner, sid } = await sharedCalendar();
    // Legacy account without a time zone: the device does not erase anyone's time zone, so the fixture starts
    // without one.
    await h.db.prepare("UPDATE users SET time_zone = NULL WHERE id = ?1").bind(owner.id).run();

    const created = await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Horário flutuante",
      date: "2026-08-20",
      start_time: "14:00",
      end_time: "15:00",
    });
    expect(created.status).toBe(201);
    const stored = await h.db
      .prepare("SELECT time_zone FROM agenda_events WHERE id = ?1 AND user_id = ?2")
      .bind(created.json.event.id, owner.id)
      .first<{ time_zone: string | null }>();
    expect(stored?.time_zone).toBeNull();

    const declared = await h.request(owner.token, "PATCH", "/api/auth/me", { time_zone: "America/Sao_Paulo" });
    expect(declared.status).toBe(200);
    const seen = await h.request(owner.token, "GET", `/api/agenda?source_id=${sid}&from=2026-08-20&to=2026-08-20`);
    expect(seen.status).toBe(200);
    expect(seen.json.occurrences[0]).toMatchObject({ start_time: "14:00", time_zone: null });
    expect(seen.json.occurrences[0].viewer_start_time).toBeUndefined();
  });

  it("§9 · a stranger neither reads nor creates an event in someone else's shared calendar", async () => {
    const { owner, sid } = await sharedCalendar();
    const stranger = await h.createUser("Estranho");
    await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Privado",
      date: "2026-07-10",
    });
    // reading → not_found (does not leak)
    const read = await h.request(stranger.token, "GET", `/api/agenda?source_id=${sid}&${RANGE}`);
    expect(read.status).toBe(404);
    // create → not_found
    const write = await h.request(stranger.token, "POST", "/api/agenda/events", {
      source_id: sid,
      title: "Invasor",
      date: "2026-07-11",
    });
    expect(write.status).toBe(404);
  });
});

// Shared NOTE (one-page notebook): the body lives in source_items (payload.body), so it already goes through
// sourceAccess. (Not to be confused with /writing, which is note_pages and is not a source.)
describe("Shared Notebook (note) · body in source_items via sourceAccess", () => {
  it("a member reads and edits the note body; a stranger is blocked (§9)", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Par");
    const stranger = await h.createUser("Estranho");
    const r = await h.request(owner.token, "POST", "/api/sources", { type: "note", title: "Âncora" });
    expect(r.status).toBe(201);
    const sid = r.json.source.id as string;
    const it = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, {
      title: "nota",
      kind: "note",
      payload: { body: "primeira linha do dono" },
    });
    const itemId = it.json.item.id as string;
    const inv = await invite(owner.token, sid);
    expect(inv.status).toBe(201);
    expect((await accept(member.token, inv.json.token)).status).toBe(201);

    // the member sees the body
    const shared = findSource(await getSources(member.token), sid);
    expect(shared.items.find((i: any) => i.id === itemId)?.payload.body).toBe("primeira linha do dono");
    // the member edits the body (via sourceAccess); the owner sees it
    const edit = await h.request(member.token, "PATCH", `/api/sources/${sid}/items/${itemId}`, {
      payload: { body: "editado pelo par" },
    });
    expect(edit.status).toBe(200);
    const ownerSees = findSource(await getSources(owner.token), sid);
    expect(ownerSees.items.find((i: any) => i.id === itemId)?.payload.body).toBe("editado pelo par");
    // §9: a stranger does not see it
    expect(findSource(await getSources(stranger.token), sid)).toBeFalsy();
  });
});
