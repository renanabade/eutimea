import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { randomUUID } from "node:crypto";
import { sourceKey } from "../shared/keys";

describe("offline protocol for Studies and Timetable", () => {
  let h: Harness;
  it("syncs config, items and completion with cursor, conflict and idempotent retry", async () => {
    h = await makeHarness();
    const user = await h.createUser("Academic sync");
    const created = await h.request(user.token, "POST", "/api/sources", {
      type: "planner",
      title: "Estudos",
      config: {},
    });
    expect(created.status).toBe(201);
    const sourceId = created.json.source.id as string;
    const headers = { "X-Academic-Account": user.id };
    const initial = await h.request(user.token, "POST", "/api/academic/sync/pull", { after: 0, limit: 100 }, headers);
    expect(initial.status).toBe(200);
    const sourceDoc = initial.json.documents.find((doc: any) => doc.resource === "source" && doc.id === sourceId);
    expect(sourceDoc?.data.config_version).toBe(0);

    const rename = {
      type: "source.update",
      operation_id: randomUUID(),
      id: sourceId,
      source_id: sourceId,
      base_version: 0,
      data: { title: "Estudos do semestre" },
    };
    expect((await h.request(user.token, "POST", "/api/academic/sync/push", rename, headers)).json).toMatchObject({
      status: "applied",
    });
    expect((await h.request(user.token, "POST", "/api/academic/sync/push", rename, headers)).json).toMatchObject({
      duplicate: true,
    });

    const config = {
      type: "planner.config",
      operation_id: randomUUID(),
      id: sourceId,
      source_id: sourceId,
      base_version: 1,
      data: {
        source_type: "planner",
        mutations: [{ op: "add_discipline", discipline: { key: "math", label: "Matemática", color: "var(--cat-1)" } }],
      },
    };
    const applied = await h.request(user.token, "POST", "/api/academic/sync/push", config, headers);
    expect(applied.status).toBe(200);
    expect(applied.json).toMatchObject({ status: "applied", duplicate: false });
    expect((await h.request(user.token, "POST", "/api/academic/sync/push", config, headers)).json).toMatchObject({
      status: "applied",
      duplicate: true,
    });
    const stale = await h.request(
      user.token,
      "POST",
      "/api/academic/sync/push",
      {
        ...config,
        operation_id: randomUUID(),
        data: {
          ...config.data,
          mutations: [
            {
              op: "set_study",
              study_unit: "course",
              study_unit_custom: "",
              study_period: "semester",
              study_period_custom: "",
            },
          ],
        },
      },
      headers,
    );
    expect(stale.json).toMatchObject({ status: "conflict" });

    const itemId = randomUUID();
    const item = {
      type: "item.create",
      operation_id: randomUUID(),
      id: itemId,
      source_id: sourceId,
      base_version: null,
      data: { title: "Revisar limites", kind: "study", payload: { date: "2026-09-14", discipline: "math" } },
    };
    expect((await h.request(user.token, "POST", "/api/academic/sync/push", item, headers)).status).toBe(200);
    const key = sourceKey(sourceId, "2026-09-14", itemId);
    const completion = {
      type: "completion.set",
      operation_id: randomUUID(),
      id: key,
      source_id: sourceId,
      base_version: null,
      data: { source_key: key, done: true },
    };
    expect((await h.request(user.token, "POST", "/api/academic/sync/push", completion, headers)).status).toBe(200);
    const pulled = await h.request(user.token, "POST", "/api/academic/sync/pull", { after: 0, limit: 100 }, headers);
    expect(
      pulled.json.documents.some(
        (doc: any) => doc.resource === "item" && doc.id === itemId && doc.data.payload.date === "2026-09-14",
      ),
    ).toBe(true);
    expect(
      pulled.json.documents.some((doc: any) => doc.resource === "completion" && doc.id === key && !doc.deleted),
    ).toBe(true);
  }, 30_000);

  it("delivers the account's documents on the first page even after writes from other accounts", async () => {
    const other = await h.createUser("Academic other");
    for (let i = 0; i < 3; i++)
      expect(
        (await h.request(other.token, "POST", "/api/sources", { type: "planner", title: "Outro " + i, config: {} }))
          .status,
      ).toBe(201);
    const user = await h.createUser("Academic paging");
    const headers = { "X-Academic-Account": user.id };
    const before = (await h.request(user.token, "POST", "/api/academic/sync/pull", { after: 0, limit: 100 }, headers))
      .json.until as number;
    const created = await h.request(user.token, "POST", "/api/sources", {
      type: "planner",
      title: "Meus estudos",
      config: {},
    });
    for (let i = 0; i < 3; i++)
      expect(
        (await h.request(other.token, "POST", "/api/sources", { type: "planner", title: "Depois " + i, config: {} }))
          .status,
      ).toBe(201);
    const page = await h.request(
      user.token,
      "POST",
      "/api/academic/sync/pull",
      { after: Math.max(0, before - 3), limit: 1 },
      headers,
    );
    expect(page.json.documents.map((doc: any) => doc.id)).toEqual([created.json.source.id]);
    expect(page.json.has_more).toBe(false);
  }, 30_000);

  it("applies Timetable through the same package and keeps writes restricted to the owner", async () => {
    const owner = await h.createUser("Grade sync");
    const member = await h.createUser("Grade member");
    const created = await h.request(owner.token, "POST", "/api/sources", {
      type: "timetable",
      title: "Grade",
      config: { timetable: [] },
    });
    const sourceId = created.json.source.id as string;
    const headers = { "X-Academic-Account": owner.id };
    const pull = await h.request(owner.token, "POST", "/api/academic/sync/pull", { after: 0, limit: 100 }, headers);
    const sourceDoc = pull.json.documents.find((doc: any) => doc.resource === "source" && doc.id === sourceId);
    const operation = {
      type: "timetable.config",
      operation_id: randomUUID(),
      id: sourceId,
      source_id: sourceId,
      base_version: sourceDoc.data.config_version,
      data: {
        source_type: "timetable",
        mutations: [
          {
            op: "add_slot",
            slot: { id: "slot-1", weekday: 2, start: "08:00", end: "09:00", label: "Laboratório", detail: "Sala 2" },
          },
        ],
      },
    };
    expect((await h.request(owner.token, "POST", "/api/academic/sync/push", operation, headers)).json).toMatchObject({
      status: "applied",
    });
    const invite = await h.request(owner.token, "POST", `/api/sources/${sourceId}/invite`, {});
    expect((await h.request(member.token, "POST", `/api/invites/${invite.json.token}/accept`, {})).status).toBe(201);
    expect(
      (
        await h.request(
          member.token,
          "POST",
          "/api/academic/sync/push",
          { ...operation, operation_id: randomUUID() },
          { "X-Academic-Account": member.id },
        )
      ).status,
    ).toBe(404);
  }, 30_000);

  afterAll(async () => {
    await h?.dispose();
  });
});
