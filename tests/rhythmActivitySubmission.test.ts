import { afterAll, beforeAll, expect, it } from "vitest";
import type { SourceItem } from "../shared/types";
import type { RhythmSyncDocument } from "../shared/rhythm/sync";
import { applyRhythmLocalChange, rhythmSources } from "../src/features/rhythm/local/model";
import {
  saveRhythmActivity,
  type ActivityDraft,
  type ActivityUpdate,
} from "../src/features/source/rhythmActivitySubmission";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h?.dispose();
});

async function activity() {
  const user = await h.createUser();
  const source = await h.request(user.token, "POST", "/api/sources", { type: "rhythm", title: "Semana sintética" });
  const route = `/api/sources/${source.json.source.id}/items`;
  const draft: ActivityDraft = {
    title: "Ler",
    days: [1, 3],
    moment: "manha",
    time: "08:00",
    remote: true,
    sourceRequest: crypto.randomUUID(),
    itemRequest: crypto.randomUUID(),
  };
  const add = async (value: ActivityDraft) => {
    const response = await h.request(user.token, "POST", route, {
      request_id: value.itemRequest,
      title: value.title,
      kind: "slot",
      payload: {
        dow: value.days,
        ...(value.moment ? { moment: value.moment } : {}),
        ...(value.time ? { time: value.time } : {}),
      },
    });
    expect(response.status).toBeLessThan(300);
    return response.json as { item: SourceItem };
  };
  const update = async ({ targetSourceId, itemId, remote: _remote, ...body }: ActivityUpdate) => {
    const response = await h.request(user.token, "PATCH", `/api/sources/${targetSourceId}/items/${itemId}`, body);
    expect(response.status).toBe(200);
    return response.json as { item: SourceItem };
  };
  const items = async () => (await h.request(user.token, "GET", "/api/sources")).json.sources[0].items as SourceItem[];
  return { draft, add, update, items, user };
}

it("keeps edits on the same habit after a lost create response, including removing period and time", async () => {
  const { draft, add, update, items } = await activity();
  const lost = await add(draft);
  const result = await saveRhythmActivity({
    draft: { ...draft, title: "  Caminhar  ", days: [0, 6], moment: "", time: "" },
    checkpoint: async () => {},
    add,
    update,
    reset: async () => {},
  });
  expect(result.item.id).toBe(lost.item.id);
  expect(result.item.title).toBe("Caminhar");
  expect(result.item.payload.dow).toEqual([0, 6]);
  expect(result.item.payload.moment ?? "").toBe("");
  expect(result.item.payload.time ?? "").toBe("");
  expect(await items()).toMatchObject([result.item]);
});

it("keeps the draft until reconciliation succeeds and retries a lost update without duplicating", async () => {
  const { draft, add, update, items } = await activity();
  const first = await add(draft);
  const edited = { ...draft, title: "Caminhar", days: [2] };
  let cleared = false;
  await expect(
    saveRhythmActivity({
      draft: edited,
      checkpoint: async () => {},
      add,
      update: async (value) => {
        await update(value);
        throw new Error("lost_update_response");
      },
      reset: async () => {
        cleared = true;
      },
    }),
  ).rejects.toThrow("lost_update_response");
  expect(cleared).toBe(false);
  const result = await saveRhythmActivity({
    draft: edited,
    checkpoint: async () => {},
    add,
    update,
    reset: async () => {
      cleared = true;
    },
  });
  expect(cleared).toBe(true);
  expect(result.item.id).toBe(first.item.id);
  expect(result.item.title).toBe("Caminhar");
  expect(await items()).toMatchObject([result.item]);
});

it("removes optional fields through the real local validation and sync path", async () => {
  const { draft, add, update, items, user } = await activity();
  const first = await add(draft);
  await update({
    targetSourceId: first.item.source_id,
    itemId: first.item.id,
    payload: { ...first.item.payload, note: "synthetic retained detail" },
  });
  const headers = { "X-Rhythm-Account": user.id };
  const pulled = await h.request(user.token, "POST", "/api/rhythm/sync/pull", { after: 0, limit: 100 }, headers);
  const documents = pulled.json.documents as RhythmSyncDocument[];
  const result = await saveRhythmActivity({
    draft: { ...draft, remote: false, title: "Caminhar", moment: "", time: "" },
    checkpoint: async () => {},
    add,
    reset: async () => {},
    update: async ({ targetSourceId, itemId, remote: _remote, ...data }) => {
      const operation = {
        type: "item.update" as const,
        operation_id: crypto.randomUUID(),
        id: itemId,
        source_id: targetSourceId,
        base_version: documents.find((doc) => doc.resource === "item" && doc.id === itemId)!.version,
        data,
      };
      const next = applyRhythmLocalChange(documents, operation, "2026-09-27T15:00:00Z", true, user.id);
      const pushed = await h.request(user.token, "POST", "/api/rhythm/sync/push", operation, headers);
      expect(pushed.status).toBe(200);
      return { item: rhythmSources(next)[0].items.find((item) => item.id === itemId)! };
    },
  });
  expect(result.item.payload).toEqual({ dow: [1, 3], note: "synthetic retained detail" });
  expect(await items()).toMatchObject([result.item]);
});

it("keeps remote onboarding reconciliation on the server before confirming its receipt", async () => {
  const { draft, add, update } = await activity();
  await add(draft);
  const result = await saveRhythmActivity({
    draft: { ...draft, title: "Caminhar" },
    checkpoint: async () => {},
    add,
    reset: async () => {},
    update: async (value) => {
      if (value.remote !== true) throw new Error("remote_receipt_required");
      return update(value);
    },
  });
  expect(result.item.title).toBe("Caminhar");
});

it("returns the actual saved habit when clearing the draft fails", async () => {
  const { draft, add, update, items } = await activity();
  const result = await saveRhythmActivity({
    draft,
    checkpoint: async () => {},
    add,
    update,
    reset: async () => {
      throw new Error("indexeddb_clear_failed");
    },
  });
  expect(result.draftCleared).toBe(false);
  expect(result.item.title).toBe("Ler");
  expect(await items()).toMatchObject([result.item]);
});

it("confirms the real receipt before cleanup can remove the retry identity", async () => {
  const { draft, add, update, items } = await activity();
  let confirmed: SourceItem | undefined;
  const result = await saveRhythmActivity({
    draft,
    checkpoint: async () => {},
    add,
    update,
    onConfirmed: (receipt) => {
      confirmed = receipt.item;
    },
    reset: async () => {
      if (!confirmed) throw new Error("receipt_not_recorded_before_cleanup");
      expect(await items()).toMatchObject([confirmed]);
    },
  });
  expect(result.draftCleared).toBe(true);
  expect(confirmed).toEqual(result.item);
});

it("does not create a habit before its retry identity is durably checkpointed", async () => {
  const { draft, add, update, items } = await activity();
  await expect(
    saveRhythmActivity({
      draft,
      checkpoint: async () => {
        throw new Error("checkpoint_failed");
      },
      add,
      update,
      reset: async () => {},
    }),
  ).rejects.toThrow("checkpoint_failed");
  expect(await items()).toEqual([]);
});
