import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

async function newSource(user: TestUser, type: string, title: string, category_ids: string[] = []) {
  const response = await h.request(user.token, "POST", "/api/sources", { type, title, category_ids });
  expect(response.status).toBe(201);
  return response.json.source as any;
}

describe("independent copy of a source", () => {
  it("copies content, but shares neither identity nor check history", async () => {
    const owner = await h.createUser("Dono");
    const category = await h.request(owner.token, "POST", "/api/categories", { name: "Casa" });
    const source = await newSource(owner, "list", "Compras", [category.json.category.id]);
    const item = await h.request(owner.token, "POST", `/api/sources/${source.id}/items`, {
      title: "Pão",
      payload: { note: "integral" },
    });
    expect(item.status).toBe(201);

    const key = `${source.id}|2026-08-02|${item.json.item.id}`;
    expect(
      (await h.request(owner.token, "POST", "/api/completion/toggle", { source_key: key, done: true })).status,
    ).toBe(200);

    const copied = await h.request(owner.token, "POST", `/api/sources/${source.id}/copy`, {});
    expect(copied.status).toBe(201);
    expect(copied.json.source.id).not.toBe(source.id);
    expect(copied.json.source.user_id).toBe(owner.id);
    expect(copied.json.source.title).toBe("Compras");
    expect(copied.json.source.category_ids).toEqual([category.json.category.id]);
    expect(copied.json.source.items[0].title).toBe("Pão");
    expect(copied.json.source.items[0].id).not.toBe(item.json.item.id);
    expect(copied.json.source.items[0].payload).toEqual({ note: "integral" });

    const history = await h.db
      .prepare("SELECT COUNT(*) AS n FROM completion_log WHERE source_id = ?1")
      .bind(copied.json.source.id)
      .first<{ n: number }>();
    expect(history?.n ?? 0).toBe(0);
    const memberships = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1")
      .bind(copied.json.source.id)
      .first<{ n: number }>();
    expect(memberships?.n ?? 0).toBe(0);
  });

  it("allows a member to make a copy of their own without carrying the owner account's areas", async () => {
    const owner = await h.createUser("Dona");
    const member = await h.createUser("Membro");
    const category = await h.request(owner.token, "POST", "/api/categories", { name: "Trabalho" });
    const source = await newSource(owner, "list", "Lista compartilhada", [category.json.category.id]);
    await h.request(owner.token, "POST", `/api/sources/${source.id}/items`, { title: "Documento" });
    const invite = await h.request(owner.token, "POST", `/api/sources/${source.id}/invite`, {});
    expect(invite.status).toBe(201);
    expect((await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {})).status).toBe(201);

    const copied = await h.request(member.token, "POST", `/api/sources/${source.id}/copy`, {});
    expect(copied.status).toBe(201);
    expect(copied.json.source.user_id).toBe(member.id);
    expect(copied.json.source.category_ids).toEqual([]);
    expect(copied.json.source.items.map((i: any) => i.title)).toEqual(["Documento"]);
    const members = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_members WHERE source_id = ?1")
      .bind(copied.json.source.id)
      .first<{ n: number }>();
    expect(members?.n ?? 0).toBe(0);
  });

  it("copies series and exceptions of a shared Calendar into an account without its own Calendar", async () => {
    const owner = await h.createUser("Agenda");
    const member = await h.createUser("Agenda recebida");
    const source = await newSource(owner, "calendar", "Agenda");
    const event = await h.request(owner.token, "POST", "/api/agenda/events", {
      source_id: source.id,
      title: "Ensaio",
      date: "2026-08-03",
      recurrence: { freq: "weekly", interval: 1 },
    });
    expect(event.status).toBe(201);
    const seriesId = event.json.event.series_id as string;
    expect(
      (
        await h.request(owner.token, "POST", "/api/agenda/exceptions", {
          series_id: seriesId,
          original_date: "2026-08-10",
          action: "modify",
          payload: { title: "Ensaio adiado", all_day: true },
        })
      ).status,
    ).toBe(200);

    const invite = await h.request(owner.token, "POST", `/api/sources/${source.id}/invite`, {});
    expect(invite.status).toBe(201);
    expect((await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {})).status).toBe(201);

    const copied = await h.request(member.token, "POST", `/api/sources/${source.id}/copy`, {});
    expect(copied.status).toBe(201);
    expect(copied.json.copied).toEqual({ events: 1, exceptions: 1 });
    const newSourceId = copied.json.source.id as string;
    const occurrences = await h.request(
      member.token,
      "GET",
      `/api/agenda?source_id=${newSourceId}&from=2026-08-03&to=2026-08-17`,
    );
    expect(occurrences.status).toBe(200);
    expect(occurrences.json.occurrences.find((o: any) => o.date === "2026-08-03")?.title).toBe("Ensaio");
    expect(occurrences.json.occurrences.find((o: any) => o.date === "2026-08-10")?.title).toBe("Ensaio adiado");
    expect(occurrences.json.occurrences.find((o: any) => o.date === "2026-08-10")?.all_day).toBe(true);
    const rows = await h.db
      .prepare("SELECT id, source_id FROM agenda_events WHERE source_id = ?1")
      .bind(newSourceId)
      .all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].id).not.toBe(seriesId);
  });

  it("does not duplicate singleton sources in the same routine of the account", async () => {
    const owner = await h.createUser("Fontes únicas");
    for (const type of ["rhythm", "tasks", "picker"]) {
      const source = await newSource(owner, type, `Única ${type}`);
      const copied = await h.request(owner.token, "POST", `/api/sources/${source.id}/copy`, {});
      expect(copied.status, type).toBe(409);
      expect(copied.json.error, type).toBe("singleton_exists");
      expect(copied.json.source_id, type).toBe(source.id);

      const count = await h.db
        .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = ?2")
        .bind(owner.id, type)
        .first<{ n: number }>();
      expect(count?.n ?? 0, type).toBe(1);
    }
  });

  it("does not confirm a source for someone without access", async () => {
    const owner = await h.createUser("Privado");
    const stranger = await h.createUser("Estranho");
    const source = await newSource(owner, "list", "Segredo");
    expect((await h.request(stranger.token, "POST", `/api/sources/${source.id}/copy`, {})).status).toBe(404);
  });

  it("atomically copies a source at the 500-item cap using few statements", async () => {
    const owner = await h.createUser("Fonte grande");
    const source = await newSource(owner, "list", "Arquivo completo");
    const rows = Array.from({ length: 500 }, (_, index) => ({
      id: `large-${index}`,
      source_id: source.id,
      user_id: owner.id,
      title: `Item ${index + 1}`,
      payload_json: JSON.stringify({ note: `nota ${index + 1}` }),
      position: index,
    }));
    await h.db
      .prepare(
        `INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.source_id'),
              json_extract(value, '$.user_id'), 'task', json_extract(value, '$.title'),
              json_extract(value, '$.payload_json'), json_extract(value, '$.position')
       FROM json_each(?1)`,
      )
      .bind(JSON.stringify(rows))
      .run();

    const copied = await h.request(owner.token, "POST", `/api/sources/${source.id}/copy`, {});
    expect(copied.status).toBe(201);
    expect(copied.json.source.items).toHaveLength(500);
    const count = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_items WHERE source_id = ?1")
      .bind(copied.json.source.id)
      .first<{ n: number }>();
    expect(count?.n).toBe(500);
  });
});

describe("independent copy · encrypted content", () => {
  const KEK = randomBytes(32).toString("base64");
  let encryptedHarness: Harness;

  beforeAll(async () => {
    encryptedHarness = await makeHarness({ CONTENT_KEK: KEK });
  });
  afterAll(async () => {
    await encryptedHarness.dispose();
  });

  it("re-encrypts title and item for the destination account, without copying ciphertext/AAD", async () => {
    const owner = await encryptedHarness.createUser("Dono cifrado");
    const sourceResponse = await encryptedHarness.request(owner.token, "POST", "/api/sources", {
      type: "list",
      title: "Segredo da casa",
    });
    const sourceId = sourceResponse.json.source.id as string;
    const itemResponse = await encryptedHarness.request(owner.token, "POST", `/api/sources/${sourceId}/items`, {
      title: "Senha do portão",
      payload: { note: "não fica em claro" },
    });
    const itemId = itemResponse.json.item.id as string;
    const original = await encryptedHarness.db
      .prepare("SELECT title, title_enc FROM sources WHERE id = ?1")
      .bind(sourceId)
      .first<{ title: string; title_enc: string | null }>();
    const originalItem = await encryptedHarness.db
      .prepare("SELECT title, title_enc, payload_json, payload_enc FROM source_items WHERE id = ?1")
      .bind(itemId)
      .first<{ title: string; title_enc: string | null; payload_json: string; payload_enc: string | null }>();
    expect(original?.title).toBe("");
    expect(original?.title_enc).toBeTruthy();
    expect(originalItem?.title).toBe("");
    expect(originalItem?.payload_enc).toBeTruthy();

    const copied = await encryptedHarness.request(owner.token, "POST", `/api/sources/${sourceId}/copy`, {});
    expect(copied.status).toBe(201);
    const newSourceId = copied.json.source.id as string;
    const clone = await encryptedHarness.db
      .prepare("SELECT title, title_enc FROM sources WHERE id = ?1")
      .bind(newSourceId)
      .first<{ title: string; title_enc: string | null }>();
    const cloneItem = await encryptedHarness.db
      .prepare("SELECT title, title_enc, payload_enc FROM source_items WHERE source_id = ?1")
      .bind(newSourceId)
      .first<{ title: string; title_enc: string | null; payload_enc: string | null }>();
    expect(clone?.title).toBe("");
    expect(clone?.title_enc).toBeTruthy();
    expect(clone?.title_enc).not.toBe(original?.title_enc);
    expect(cloneItem?.title).toBe("");
    expect(cloneItem?.title_enc).toBeTruthy();
    expect(cloneItem?.title_enc).not.toBe(originalItem?.title_enc);
    expect(cloneItem?.payload_enc).toBeTruthy();
    expect(cloneItem?.payload_enc).not.toBe(originalItem?.payload_enc);
    expect(copied.json.source.title).toBe("Segredo da casa");
    expect(copied.json.source.items[0].payload).toEqual({ note: "não fica em claro" });
  });
});
