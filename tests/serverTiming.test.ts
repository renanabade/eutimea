import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";
import { instrumentD1 } from "../worker/lib/serverTiming";

let h: Harness, user: TestUser;
beforeAll(async () => {
  h = await makeHarness();
  user = await h.createUser("Timing user");
});
afterAll(async () => {
  await h?.dispose();
});

describe("Server-Timing on the API", () => {
  it("reports db time with the query count, decrypt and total, and nothing else", async () => {
    const response = await h.request(user.token, "GET", "/api/statistics/preview");
    expect(response.status).toBe(200);
    const header = response.headers.get("server-timing") ?? "";
    const match = /^db;dur=\d+\.\d;desc="(\d+) queries, summed", decrypt;dur=\d+\.\d, total;dur=\d+\.\d$/.exec(header);
    expect(match, header).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThan(0);
  });

  it("accepts boot samples with durations only and refuses anything else", async () => {
    const sample = { platform: "web", remembered: true, boot: 812, dexie_hydrate: 64, first_paint_today: 1300 };
    expect((await h.request(user.token, "POST", "/api/metrics/boot-timing", sample)).status).toBe(200);
    expect(
      (await h.request(user.token, "POST", "/api/metrics/boot-timing", { ...sample, path: "/statistics" })).status,
    ).not.toBe(200);
    expect((await h.request(null, "POST", "/api/metrics/boot-timing", sample)).status).toBe(401);
  });

  it("keeps D1 batches working with instrumented statements", async () => {
    const db = instrumentD1(h.db);
    expect(instrumentD1(h.db)).toBe(db);
    const [first, second] = await db.batch([db.prepare("SELECT ?1 AS n").bind(1), db.prepare("SELECT 2 AS n")]);
    expect(first!.results).toEqual([{ n: 1 }]);
    expect(second!.results).toEqual([{ n: 2 }]);
    expect(await db.prepare("SELECT ?1 AS n").bind(3).first("n")).toBe(3);
  });
});
