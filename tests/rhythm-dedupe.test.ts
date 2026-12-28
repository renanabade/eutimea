// tests/rhythm-dedupe.test.ts: the Rhythm is a SINGLETON (criteria §6): the worker refuses to create a 2nd "rhythm"
// per user. Proves that an onboarding retry/double POST does NOT generate an orphan rhythm source: the 2nd creation
// returns the existing one (deduped) and D1 keeps exactly one.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
let user: TestUser;
let other: TestUser;

beforeAll(async () => {
  h = await makeHarness();
  user = await h.createUser();
  other = await h.createUser();
});
afterAll(() => h.dispose());

const rhythmBody = {
  type: "rhythm",
  title: "Ritmo semanal",
  color: "var(--cat-1)",
  config: { occurrence_granularity: "week" },
  category_ids: [],
};

describe("rhythm: defensive dedupe in the worker (singleton, CONTRACTS §9 / criteria §6)", () => {
  it("a 2nd POST /sources rhythm does NOT create another source; it returns the existing one (deduped)", async () => {
    const first = await h.request(user.token, "POST", "/api/sources", rhythmBody);
    expect(first.status).toBe(201);
    const firstId = first.json.source.id as string;

    // Retry (network dropped mid onboarding, user clicked again): same body once more.
    const second = await h.request(user.token, "POST", "/api/sources", rhythmBody);
    expect(second.status).toBe(200); // non-201: nothing was created
    expect(second.json.deduped).toBe(true);
    expect(second.json.source.id).toBe(firstId); // reuses the SAME source

    // Third one, to be sure (triple double-click).
    await h.request(user.token, "POST", "/api/sources", rhythmBody);

    const row = await h.db
      .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'rhythm'")
      .bind(user.id)
      .first<{ n: number }>();
    expect(row?.n).toBe(1); // exactly ONE rhythm, never orphans
  });

  it("dedupe is per user: another account creates its own rhythm (user_id scope, §9)", async () => {
    const mine = await h.request(other.token, "POST", "/api/sources", rhythmBody);
    expect(mine.status).toBe(201); // new account, no rhythm yet → actually creates
    const otherCount = await h.db
      .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'rhythm'")
      .bind(other.id)
      .first<{ n: number }>();
    expect(otherCount?.n).toBe(1); // user's dedupe did not affect other
    const userCount = await h.db
      .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'rhythm'")
      .bind(user.id)
      .first<{ n: number }>();
    expect(userCount?.n).toBe(1); // and user still has exactly one
  });

  it("NON-singleton sources (e.g. list) can still repeat", async () => {
    const listBody = { type: "list", title: "Lista", category_ids: [] };
    const a = await h.request(user.token, "POST", "/api/sources", listBody);
    const b = await h.request(user.token, "POST", "/api/sources", listBody);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.json.source.id).not.toBe(b.json.source.id);
  });
});
