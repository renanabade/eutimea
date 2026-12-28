import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { openShoppingLocal } from "../src/features/shopping/local/store";
import { openReadingLocal } from "../src/features/reading/local/store";
import { openWorkoutLocal } from "../src/features/workout/local/store";
import { openAcademicLocal } from "../src/features/academic/local/store";
import { openAgendaLocal } from "../src/features/agenda/local/store";

Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

// #60 (B20): whoever accepts the invitation after having synced already has a cursor beyond the
// source's old versions. The replica needs to bring old items and checks without recreating the invitation.
type Doc = { resource: string; id: string; source_id: string; deleted: boolean };
type Store = { sync(): Promise<void>; documents(): Promise<Doc[]>; close(): Promise<void> };
type Opener = (options: { userId: string; deviceId: string; transport: any }) => Promise<Store>;

const families: Array<{
  family: string;
  type: string;
  header: string;
  open: Opener;
  payload?: Record<string, unknown>;
}> = [
  {
    family: "shopping",
    type: "shopping",
    header: "X-Shopping-Account",
    open: openShoppingLocal as Opener,
    payload: { preco: 1, qtde: 1 },
  },
  { family: "reading", type: "reading_list", header: "X-Reading-Account", open: openReadingLocal as Opener },
  { family: "workout", type: "workout", header: "X-Workout-Account", open: openWorkoutLocal as Opener },
  { family: "academic", type: "planner", header: "X-Academic-Account", open: openAcademicLocal as Opener },
  { family: "agenda", type: "calendar", header: "X-Agenda-Account", open: openAgendaLocal as Opener },
];

describe("shared source accepted after the first sync", () => {
  let h: Harness, owner: TestUser, member: TestUser;
  beforeAll(async () => {
    h = await makeHarness({ CONTENT_KEK: Buffer.alloc(32, 23).toString("base64") });
    owner = await h.createUser("Dona sintética");
    member = await h.createUser("Participante sintética");
  });
  afterAll(async () => {
    await h?.dispose();
  });

  async function request(user: TestUser, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const result = await h.request(user.token, "POST", `/api${path}`, body, headers);
    expect(result.status, `${path}: ${JSON.stringify(result.json)}`).toBeLessThan(300);
    return result.json;
  }

  async function addEntries(user: TestUser, family: (typeof families)[number], sourceId: string, count: number) {
    const ids: string[] = [];
    for (let n = 0; n < count; n++) {
      if (family.family === "agenda") {
        const id = randomUUID();
        await request(
          user,
          "/agenda/sync/push",
          {
            type: "event.create",
            operation_id: randomUUID(),
            id,
            source_id: sourceId,
            base_version: null,
            data: {
              source_id: sourceId,
              title: `Evento sintético ${n}`,
              date: "2026-10-20",
              start_time: "09:00",
              end_time: "10:00",
              time_zone: "America/Sao_Paulo",
            },
          },
          { [family.header]: user.id },
        );
        ids.push(id);
      } else {
        ids.push(
          (
            await request(user, `/sources/${sourceId}/items`, {
              title: `Item sintético ${n}`,
              kind: "task",
              payload: family.payload ?? {},
            })
          ).item.id,
        );
      }
    }
    return ids;
  }

  it.each(families)(
    "$family: the next sync brings the old items of the shared source",
    async (family) => {
      const shared = (await request(owner, "/sources", { type: family.type, title: "Compartilhada", category_ids: [] }))
        .source;
      const old = await addEntries(owner, family, shared.id, 3);

      // The participant uses their own source afterwards: their cursor passes the shared one's versions.
      const own = (await request(member, "/sources", { type: family.type, title: "Minha", category_ids: [] })).source;
      await addEntries(member, family, own.id, 1);
      const pull = (query: object) =>
        request(member, `/${family.family}/sync/pull`, { ...query, limit: 2 }, { [family.header]: member.id });
      const transport = {
        authenticate: async () => member.id,
        pull,
        push: (op: unknown) => request(member, `/${family.family}/sync/push`, op, { [family.header]: member.id }),
      };
      const store = await family.open({ userId: member.id, deviceId: randomUUID(), transport });
      await store.sync();
      expect((await store.documents()).some((doc) => doc.source_id === shared.id)).toBe(false);

      const invite = await request(owner, `/sources/${shared.id}/invite`, {});
      await request(member, `/invites/${invite.token}/accept`, {});
      await store.sync();
      const ids = (await store.documents())
        .filter((doc) => doc.source_id === shared.id && !doc.deleted)
        .map((doc) => doc.id);
      expect(ids).toEqual(expect.arrayContaining([shared.id, ...old]));
      await store.close();
    },
    60_000,
  );
});
