// tests/param-limits.test.ts: D1's cap of ~100 parameters per statement.
//
// LIMITS.sources = 200, so an `IN (?,?,…)` with one placeholder per id blows up (→ 500) on a large account. These
// tests forge ~150 ids at each fixed call site and prove that the endpoint RESPONDS (not 500) and returns the SAME
// data set:
//   • completion GET / (hot path of Today), fixed by CHUNKING `shared`;
//   • scenarios duplicate (fetchWithItems), fixed by a SUBQUERY against sources.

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

describe("D1 param limit · completion GET with many shared sources (chunking)", () => {
  it("~150 shared sources → 200 (not 500), with correct done_keys + authors", { timeout: 60_000 }, async () => {
    const owner = await h.createUser("Dono150");
    const member = await h.createUser("Membro");

    // 150 of the owner's sources, each WITH a guest → sharedSourceIds(owner) returns all 150 (second branch: "my
    // sources that have a member"). That is what blew up the IN.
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
    // a check on a shared source, made BY THE MEMBER (author != the one querying)
    const sharedKey = sourceKey(sharedIds[0]!, "2026-07-18", "item-a");
    stmts.push(
      h.db
        .prepare(
          "INSERT INTO completion_log (source_key, user_id, source_id, scope_key, done, completed_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
        )
        .bind(sharedKey, member.id, sharedIds[0]!, "2026-07-18", "2026-07-18T10:00:00.000Z"),
    );
    // a check on a PERSONAL source (no guest), made by the owner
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
    expect(res.status).toBe(200); // before chunking: 500 (params > ~100)

    const doneKeys: string[] = res.json.done_keys;
    // no duplicate despite N/90 = 2 blocks (dedup by source_key)
    expect(new Set(doneKeys).size).toBe(doneKeys.length);
    expect(doneKeys).toContain(sharedKey); // member's check on a shared source
    expect(doneKeys).toContain(ownKey); // own check on a personal source

    // authors: only the SHARED source key exposes who checked (the member); the personal one does not
    expect(res.json.authors[sharedKey]).toBe(member.id);
    expect(res.json.authors[ownKey]).toBeUndefined();
  });

  it("without shared sources it keeps working (a single query)", async () => {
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

describe("D1 param limit · scenarios duplicate with many sources (subquery)", () => {
  it("~150 sources in Routine 1 → duplicate answers 201 and clones all (not 500)", { timeout: 60_000 }, async () => {
    const u = await h.createUser("Grande");

    const N = 150;
    const rows = Array.from({ length: N }, (_, index) => ({
      id: `dup-${u.id}-${index}`,
      userId: u.id,
      title: `S${index}`,
      itemTitle: `Item ${index}`,
      position: index,
    }));
    // omitted scenario_id = NULL = Routine 1 (the active one by default). Setting up via JSON avoids hundreds of
    // statements competing with the other suite files in the same Miniflare.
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
    expect(dup.status).toBe(201); // fetchWithItems by subquery: no parameter overflow
    const dupId = dup.json.scenario.id as string;

    const all = (await h.request(u.token, "GET", "/api/sources")).json.sources as { scenario_id: string | null }[];
    expect(all.length).toBe(N * 2); // 150 originals (NULL) + 150 clones (in the new routine)
    expect(all.filter((s) => s.scenario_id === dupId).length).toBe(N);
    expect(all.filter((s) => s.scenario_id === null).length).toBe(N);
  });
});
