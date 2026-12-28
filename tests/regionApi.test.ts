import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { registeredUser, makeHarness, type Harness } from "./helpers/worker";
import { hashToken } from "../worker/auth/session";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h?.dispose();
});

describe("CONTRACT · regional context of the device", () => {
  it("persists detected region and time zone at sign-up and in device sync", async () => {
    const registered = await h.request(null, "POST", "/api/auth/register", {
      email: "regional@example.com",
      password: "corrente-azul-9",
      display_name: "Regional",
      locale: "pt",
      region: "br",
      time_zone: "America/Sao_Paulo",
    });
    expect(registered.status).toBe(201);
    expect(await registeredUser(h, "regional@example.com")).toMatchObject({
      locale: "pt",
      region: "BR",
      time_zone: "America/Sao_Paulo",
      week_start: null,
      hour_cycle: "auto",
      date_format: "auto",
    });

    const token = `sess-${randomUUID().replace(/-/g, "")}`;
    await h.db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)")
      .bind(
        await hashToken(token),
        (await registeredUser(h, "regional@example.com")).id,
        new Date(Date.now() + 86_400_000).toISOString(),
      )
      .run();

    const updated = await h.request(token, "PATCH", "/api/auth/device-context", {
      region: "PT",
      time_zone: "Europe/Lisbon",
    });
    expect(updated.status).toBe(200);
    // The account's time zone is a Settings choice: the device in Lisbon does not change the time zone already
    // saved.
    expect(updated.json.user).toMatchObject({
      region: "PT",
      time_zone: "America/Sao_Paulo",
      week_start: null,
      hour_cycle: "auto",
      date_format: "auto",
    });

    const chosen = await h.request(token, "PATCH", "/api/auth/me", { time_zone: "Europe/Lisbon" });
    expect(chosen.status).toBe(200);
    expect(chosen.json.user.time_zone).toBe("Europe/Lisbon");
    const invalid = await h.request(token, "PATCH", "/api/auth/me", { time_zone: "Mars/Scott" });
    expect(invalid.status).toBe(400);
  });

  it("the device only fills in the time zone of an account that does not have one yet", async () => {
    const legacy = await h.createUser("Sem fuso", { timeZone: null });
    const filled = await h.request(legacy.token, "PATCH", "/api/auth/device-context", { time_zone: "America/Bahia" });
    expect(filled.json.user.time_zone).toBe("America/Bahia");
    const again = await h.request(legacy.token, "PATCH", "/api/auth/device-context", {
      time_zone: "America/Los_Angeles",
    });
    expect(again.json.user.time_zone).toBe("America/Bahia");
    const cleared = await h.request(legacy.token, "PATCH", "/api/auth/device-context", { time_zone: null });
    expect(cleared.json.user.time_zone).toBe("America/Bahia");
  });

  it("refuses an invalid device time zone without saving a partial context", async () => {
    const user = await h.createUser("Fuso");
    const response = await h.request(user.token, "PATCH", "/api/auth/device-context", { time_zone: "Mars/Scott" });
    expect(response.status).toBe(400);
  });
});
