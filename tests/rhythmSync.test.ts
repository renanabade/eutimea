import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { randomUUID } from "node:crypto";
import { sourceKey } from "../shared/keys";
import { weekOccurrenceKey } from "../shared/occurrence";
import { rhythmDoneKeys } from "../src/features/rhythm/local/model";

// Uma escrita concorrente real logo antes do lote atômico do sync, uma vez só.
function beforeBatch(db: D1Database, compete: () => Promise<void>): D1Database {
  let pending = true;
  return new Proxy(db, {
    get(target, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (pending) {
            pending = false;
            await compete();
          }
          return target.batch(statements);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("protocolo offline de Ritmo", () => {
  let h: Harness, user: TestUser;
  it("a réplica local acha a marca do dia pelo escopo da semana, como o servidor", () => {
    const key = sourceKey("src", weekOccurrenceKey(new Date(2026, 8, 22), 2), "item");
    const docs = [{ resource: "completion", id: key, source_id: "src", version: 1, deleted: false, data: {} }] as never;
    expect(rhythmDoneKeys(docs, "week-2026-09-21")).toEqual(new Set([key]));
    expect(rhythmDoneKeys(docs, "week-2026-09-14")).toEqual(new Set());
  });
  it("preserva período/dias, usa ocorrência semanal e reenvio idempotente", async () => {
    h = await makeHarness();
    user = await h.createUser("Rhythm sync");
    // Marca uma semana fixa do passado: a conta precisa existir desde antes dela.
    await h.db.prepare("UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?1").bind(user.id).run();
    const source = (
      await h.request(user.token, "POST", "/api/sources", { type: "rhythm", title: "Ritmo", category_ids: [] })
    ).json.source;
    const headers = { "X-Rhythm-Account": user.id };
    expect(
      (await h.request(user.token, "POST", "/api/rhythm/sync/pull", { after: 0, limit: 100 }, headers)).status,
    ).toBe(200);
    const itemId = randomUUID();
    const create = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: null,
      data: { title: "Caminhar", kind: "item", payload: { moment: "noite", dow: [2, 4] } },
    };
    expect((await h.request(user.token, "POST", "/api/rhythm/sync/push", create, headers)).status).toBe(200);
    expect((await h.request(user.token, "POST", "/api/rhythm/sync/push", create, headers)).json).toMatchObject({
      duplicate: true,
    });
    const key = sourceKey(source.id, weekOccurrenceKey(new Date(2026, 0, 6), 2), itemId);
    const completion = {
      type: "completion.set",
      operation_id: randomUUID(),
      id: key,
      source_id: source.id,
      base_version: null,
      data: { source_key: key, done: true },
    };
    expect((await h.request(user.token, "POST", "/api/rhythm/sync/push", completion, headers)).status).toBe(200);
    const pulled = await h.request(user.token, "POST", "/api/rhythm/sync/pull", { after: 0, limit: 100 }, headers);
    expect(
      pulled.json.documents.find((doc: any) => doc.resource === "item" && doc.id === itemId)?.data.payload,
    ).toEqual({ moment: "noite", dow: [2, 4] });
    expect(pulled.json.documents.some((doc: any) => doc.resource === "completion" && doc.id === key)).toBe(true);
  }, 30_000);
  it("responde conflict, não 500, quando outra escrita passa entre a leitura da versão e o commit", async () => {
    const source = (
      await h.request(user.token, "POST", "/api/sources", { type: "rhythm", title: "Ritmo 2", category_ids: [] })
    ).json.source;
    const headers = { "X-Rhythm-Account": user.id };
    const itemId = randomUUID();
    const created = await h.request(
      user.token,
      "POST",
      "/api/rhythm/sync/push",
      {
        type: "item.create",
        operation_id: randomUUID(),
        id: itemId,
        source_id: source.id,
        base_version: null,
        data: { title: "Ler", kind: "item", payload: { dow: [1] } },
      },
      headers,
    );
    const operation = {
      type: "item.update",
      operation_id: randomUUID(),
      id: itemId,
      source_id: source.id,
      base_version: created.json.version,
      data: { title: "Proposta local" },
    };
    const racingDb = beforeBatch(h.db, async () => {
      const competing = { ...operation, operation_id: randomUUID(), data: { title: "Concorrente" } };
      expect((await h.request(user.token, "POST", "/api/rhythm/sync/push", competing, headers)).json.status).toBe(
        "applied",
      );
    });
    const result = await h.requestWithEnv(
      { DB: racingDb },
      user.token,
      "POST",
      "/api/rhythm/sync/push",
      operation,
      headers,
    );
    expect(result.status).toBe(200);
    expect(result.json.status).toBe("conflict");
    expect(result.json.current).toMatchObject({ id: itemId, data: { title: "Concorrente" } });
    expect(
      await h.db
        .prepare("SELECT 1 FROM rhythm_sync_receipts WHERE operation_id=?1")
        .bind(operation.operation_id)
        .first(),
    ).toBeNull();
  }, 30_000);
  afterAll(async () => {
    await h?.dispose();
  });
});
