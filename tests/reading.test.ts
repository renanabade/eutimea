// tests/reading.test.ts: CONTRACT of readings (reading_list, CONTRACTS §6): two orthogonal flags, read
// (completion_log) and highlight/rereading (item_flags 'highlight'), combined only at render time. FL1: checking
// "read" has to CLEAR the highlight on the SERVER (worker/routes/completion.ts /completion/toggle), so it holds
// whether it comes from Today, the shelf or the plain list, since all land on the SAME endpoint. Without this the
// book was crossed out AND showed under "Continue" at the same time, and unchecking reappeared as "· rereading"
// without the person choosing it.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function newSource(owner: TestUser, type: string, title = "Estante") {
  const r = await h.request(owner.token, "POST", "/api/sources", { type, title });
  expect(r.status).toBe(201);
  return r.json.source.id as string;
}
async function newBook(owner: TestUser, sid: string, title = "Duna") {
  const r = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title, kind: "book" });
  expect(r.status).toBe(201);
  return r.json.item.id as string;
}
// reading_list: 'identity' granularity → occurrenceKey = itemId (shared/keys.ts).
const bookKey = (sid: string, itemId: string) => `${sid}|${itemId}|${itemId}`;

async function isDone(token: string, key: string) {
  const r = await h.request(token, "GET", "/api/completion");
  expect(r.status).toBe(200);
  return (r.json.done_keys as string[]).includes(key);
}
async function hasHighlight(token: string, sid: string, key: string) {
  const r = await h.request(token, "GET", `/api/completion/flags?source_id=${sid}`);
  expect(r.status).toBe(200);
  return (r.json.flags as { source_key: string; flag: string }[]).some(
    (f) => f.source_key === key && f.flag === "highlight",
  );
}

describe("marking 'read' clears the highlight (reading_list)", () => {
  it("highlighted book (reading now) → checking read removes the highlight in the SAME call", async () => {
    const owner = await h.createUser("Leitora");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid);
    const key = bookKey(sid, itemId);

    // highlights (e.g. shelf star = "reading now")
    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);
    expect(await hasHighlight(owner.token, sid, key)).toBe(true);

    // checks "read": the SAME /toggle that Today, shelf and plain list call
    const toggled = await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(toggled.status).toBe(200);

    // crossed out AND without highlight at the same time (before: it stayed crossed out AND under "Continue")
    expect(await isDone(owner.token, key)).toBe(true);
    expect(await hasHighlight(owner.token, sid, key)).toBe(false);
  });

  it("unchecking after read does NOT reappear as 'rereading' without the person choosing it", async () => {
    const owner = await h.createUser("Leitor");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid, "Neuromancer");
    const key = bookKey(sid, itemId);

    await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" });
    await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true }); // clears the highlight

    // unchecks "read" (e.g. undo/mistake): done=false does not touch flags
    const untoggled = await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: false });
    expect(untoggled.status).toBe(200);

    expect(await isDone(owner.token, key)).toBe(false);
    expect(await hasHighlight(owner.token, sid, key)).toBe(false); // did not become "rereading" on its own
  });

  it("book never highlighted → checking read does not error (DELETE of a nonexistent flag is inert)", async () => {
    const owner = await h.createUser("Leitora2");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid, "Livro simples");
    const key = bookKey(sid, itemId);

    const toggled = await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(toggled.status).toBe(200);
    expect(await isDone(owner.token, key)).toBe(true);
  });

  it("the EXPLICIT rereading flow keeps working (uncheck + highlight again)", async () => {
    const owner = await h.createUser("Releitora");
    const sid = await newSource(owner, "reading_list");
    const itemId = await newBook(owner, sid, "Fundação");
    const key = bookKey(sid, itemId);

    // finishes the book (no highlight)
    await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true });
    expect(await isDone(owner.token, key)).toBe(true);

    // "check again over the crossed out" (CONTRACTS §6): the UI does BOTH steps: unchecks read, and ONLY THEN
    // highlights again. done=false does not touch flags, so the highlight sticks.
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: false })).status,
    ).toBe(200);
    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);

    expect(await isDone(owner.token, key)).toBe(false);
    expect(await hasHighlight(owner.token, sid, key)).toBe(true); // rereading, now by CHOICE
  });

  it("the rule belongs to the reading_list TYPE, not to any flag called 'highlight' in another source", async () => {
    const owner = await h.createUser("Comprador");
    const sid = await newSource(owner, "list", "Compras");
    const r = await h.request(owner.token, "POST", `/api/sources/${sid}/items`, { title: "Arroz" });
    const itemId = r.json.item.id as string;
    // list: granularity 'date' → occurrenceKey is the date (not the itemId)
    const key = `${sid}|2026-07-18|${itemId}`;

    expect(
      (await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" }))
        .status,
    ).toBe(200);
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);

    // source is NOT reading_list → done=true does not touch the flag
    expect(await hasHighlight(owner.token, sid, key)).toBe(true);
  });

  it("SHARED reading_list source: the member checks read and the highlight disappears for BOTH", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amiga");
    const sid = await newSource(owner, "reading_list", "Estante do casal");
    const itemId = await newBook(owner, sid, "Livro do casal");
    const key = bookKey(sid, itemId);

    const inv = await h.request(owner.token, "POST", `/api/sources/${sid}/invite`);
    expect(inv.status).toBe(201);
    expect((await h.request(member.token, "POST", `/api/invites/${inv.json.token}/accept`)).status).toBe(201);

    // the OWNER highlights; the MEMBER marks as read (shared state, sourceAccess)
    await h.request(owner.token, "POST", "/api/completion/flag", { source_key: key, flag: "highlight", value: "1" });
    expect(
      (await h.request(member.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);

    for (const tok of [owner.token, member.token]) {
      expect(await isDone(tok, key)).toBe(true);
      expect(await hasHighlight(tok, sid, key)).toBe(false);
    }
  });
});
