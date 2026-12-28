import { afterAll, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { sourceKey } from "../shared/keys";
import { occurrenceKey, weekOccurrenceKey } from "../shared/occurrence";

// The id of a completion.set is the key itself. A different id saved the completion and then broke when reading the
// version (500 with the effect applied); now it is refused before any write.
let h: Harness, user: TestUser;
beforeAll(async () => {
  h = await makeHarness();
  user = await h.createUser("Vínculo");
});
afterAll(async () => {
  await h?.dispose();
});

it.each([
  ["rhythm", "X-Rhythm-Account", { title: "Ritmo" }],
  ["cycle", "X-Cycle-Account", { title: "Casa", config: { cycle_weeks: 4 } }],
])("%s refuses a completion.set whose id is not the key, without saving", async (type, header, extra) => {
  const headers = { [header]: user.id };
  const source = (await h.request(user.token, "POST", "/api/sources", { type, category_ids: [], ...extra })).json
    .source;
  const key = sourceKey(
    source.id,
    type === "rhythm"
      ? weekOccurrenceKey(new Date(2026, 0, 6), 2)
      : occurrenceKey("date", { date: new Date(2026, 0, 7) }),
    randomUUID(),
  );
  const push = {
    type: "completion.set",
    operation_id: randomUUID(),
    id: `${key}-outro`,
    source_id: source.id,
    base_version: null,
    data: { source_key: key, done: true },
  };
  expect((await h.request(user.token, "POST", `/api/${type}/sync/push`, push, headers)).status).toBe(400);
  expect(await h.db.prepare("SELECT 1 FROM completion_log WHERE source_key = ?1").bind(key).first()).toBeNull();
});
