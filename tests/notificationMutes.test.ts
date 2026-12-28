import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { muteKeyOfNotice } from "../shared/notificationMutes";

let h: Harness;
afterEach(async () => {
  await h?.dispose();
});

describe("do not notify per item (#73)", () => {
  it("the dated notice key becomes the item key: subject and exam silence the whole series", () => {
    expect(muteKeyOfNotice("bill:sub1:2026-11-05")).toBe("bill:sub1");
    expect(muteKeyOfNotice("statement:card1:2026-11-10")).toBe("statement:card1");
    expect(muteKeyOfNotice("exam-eve:x:2026-11-03")).toBe("study:x");
    expect(muteKeyOfNotice("outro:x")).toBeNull();
  });

  it("saves, lists and removes only in the session's account, and refuses a key with content", async () => {
    h = await makeHarness();
    const a = await h.createUser(),
      b = await h.createUser();
    expect((await h.request(a.token, "PUT", "/api/notifications/mutes", { item_key: "bill:sub-1" })).status).toBe(200);
    expect((await h.request(a.token, "PUT", "/api/notifications/mutes", { item_key: "task:t1" })).status).toBe(200);
    expect((await h.request(a.token, "PUT", "/api/notifications/mutes", { item_key: "task:Pagar luz" })).status).toBe(
      400,
    );
    expect((await h.request(a.token, "GET", "/api/notifications/mutes")).json.keys).toEqual(["bill:sub-1", "task:t1"]);
    expect((await h.request(b.token, "GET", "/api/notifications/mutes")).json.keys).toEqual([]);
    await h.request(b.token, "DELETE", "/api/notifications/mutes", { item_key: "task:t1" });
    expect((await h.request(a.token, "GET", "/api/notifications/mutes")).json.keys).toContain("task:t1");
    expect((await h.request(a.token, "DELETE", "/api/notifications/mutes", { item_key: "task:t1" })).status).toBe(204);
    expect((await h.request(a.token, "GET", "/api/notifications/mutes")).json.keys).toEqual(["bill:sub-1"]);
    expect((await h.request(null, "GET", "/api/notifications/mutes")).status).toBe(401);
  });
});
