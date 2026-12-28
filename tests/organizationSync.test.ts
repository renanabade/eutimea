import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

describe("offline organization protocol", () => {
  let h: Harness;
  it("syncs Area, empty profile and active switch with retry and conflict", async () => {
    h = await makeHarness();
    const user = await h.createUser("Organização sync"),
      headers = { "X-Organization-Account": user.id };
    const initial = await h.request(
      user.token,
      "POST",
      "/api/organization/sync/pull",
      { after: 0, limit: 100 },
      headers,
    );
    expect(initial.status).toBe(200);
    const activeVersion = initial.json.documents.find((doc: any) => doc.resource === "active").version;
    const categoryId = randomUUID(),
      createArea = {
        type: "category.create",
        operation_id: randomUUID(),
        id: categoryId,
        base_version: null,
        data: { name: "Casa", parent_id: null },
      };
    const area = await h.request(user.token, "POST", "/api/organization/sync/push", createArea, headers);
    expect(area.json).toMatchObject({ status: "applied", id: categoryId, duplicate: false });
    expect(
      (await h.request(user.token, "POST", "/api/organization/sync/push", createArea, headers)).json,
    ).toMatchObject({ duplicate: true });
    const scenarioId = randomUUID(),
      scenario = await h.request(
        user.token,
        "POST",
        "/api/organization/sync/push",
        {
          type: "scenario.create",
          operation_id: randomUUID(),
          id: scenarioId,
          base_version: null,
          data: { name: "Fim de semana" },
        },
        headers,
      );
    expect(scenario.json).toMatchObject({ status: "applied", id: scenarioId });
    const latestBeforeActive = await h.request(
      user.token,
      "POST",
      "/api/organization/sync/pull",
      { after: 0, limit: 100 },
      headers,
    );
    const currentActiveVersion =
      latestBeforeActive.json.documents.find((doc: any) => doc.resource === "active")?.version ?? activeVersion;
    const active = await h.request(
      user.token,
      "POST",
      "/api/organization/sync/push",
      {
        type: "active.set",
        operation_id: randomUUID(),
        id: user.id,
        base_version: currentActiveVersion,
        data: { scenario_id: scenarioId },
      },
      headers,
    );
    expect(active.json).toMatchObject({ status: "applied", resource: "active" });
    const pulled = await h.request(
      user.token,
      "POST",
      "/api/organization/sync/pull",
      { after: 0, limit: 100 },
      headers,
    );
    expect(pulled.json.documents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resource: "category", id: categoryId }),
        expect.objectContaining({ resource: "scenario", id: scenarioId }),
        expect.objectContaining({ resource: "active", data: { scenario_id: scenarioId } }),
      ]),
    );
    const stale = await h.request(
      user.token,
      "POST",
      "/api/organization/sync/push",
      {
        type: "category.update",
        operation_id: randomUUID(),
        id: categoryId,
        base_version: area.json.version - 1,
        data: { name: "Antigo" },
      },
      headers,
    );
    expect(stale.json).toMatchObject({ status: "conflict", current: { data: { name: "Casa" } } });
  }, 30_000);
  afterAll(async () => h?.dispose());
});
