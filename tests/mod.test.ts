import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

describe("mod panel", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    await h.dispose();
  });

  it("restricts the dashboard to the authorized operational email", async () => {
    const allowed = await h.createUser("Dona");
    const otherMod = await h.createUser("Outro mod");

    await h.db.batch([
      h.db
        .prepare(
          "INSERT INTO auth_identities (id,user_id,provider,provider_uid,email) VALUES ('identity-allowed',?1,'password','dono@interno.test','dono@interno.test')",
        )
        .bind(allowed.id),
      h.db
        .prepare(
          "INSERT INTO auth_identities (id,user_id,provider,provider_uid,email) VALUES ('identity-other',?1,'password','outro@example.com','outro@example.com')",
        )
        .bind(otherMod.id),
      h.db.prepare("UPDATE users SET role='mod' WHERE id IN (?1, ?2)").bind(allowed.id, otherMod.id),
    ]);

    for (const path of ["/api/mod/dashboard", "/api/mod/%64ashboard"]) {
      const anonymous = await h.request(null, "GET", path);
      expect(anonymous.status, path).toBe(401);

      const denied = await h.request(otherMod.token, "GET", path);
      expect(denied.status, path).toBe(404);

      const authorized = await h.request(allowed.token, "GET", path);
      expect(authorized.status, path).toBe(200);
      expect(authorized.json, path).toHaveProperty("overview.total_users", 2);
    }
  });
});
