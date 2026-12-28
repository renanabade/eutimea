import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});
const env = {
  APP_URL: "https://eutimea.test",
  GOOGLE_CLIENT_ID: "google-client-test",
  GOOGLE_CLIENT_SECRET: "google-secret-test",
  GOOGLE_TOKEN_KEK: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
};

it("returns to Settings only through a valid, account-bound and single-use Google state", async () => {
  h = await makeHarness(env);
  const owner = await h.createUser("Settings owner");
  const other = await h.createUser("Other account");
  const calendar = await h.request(owner.token, "POST", "/api/sources", { type: "calendar", title: "Personal" });
  const source_id = calendar.json.source.id as string;
  const start = async () => {
    const response = await h.request(owner.token, "POST", "/api/google-calendar/connect", {
      source_id,
      return_to: "settings",
    });
    expect(response.status).toBe(200);
    return new URL(response.json.url).searchParams.get("state")!;
  };
  expect(
    (
      await h.request(owner.token, "POST", "/api/google-calendar/connect", {
        source_id,
        return_to: "https://evil.test",
      })
    ).status,
  ).toBe(400);
  expect(
    (await h.request(other.token, "POST", "/api/google-calendar/connect", { source_id, return_to: "settings" })).status,
  ).toBe(404);
  // Native receipts retain their separate allowlist and existing schema in this web-only change.
  expect(
    (
      await h.request(owner.token, "POST", "/api/google-calendar/connect", {
        source_id,
        return_to: "settings",
        native_challenge: "a".repeat(64),
      })
    ).status,
  ).toBe(400);

  const canceledState = await start();
  const foreign = await h.request(
    other.token,
    "GET",
    `/api/google-calendar/callback?state=${canceledState}&error=access_denied`,
  );
  expect(foreign.headers.get("location")).toBe("/calendar?google=connection_failed");
  const canceled = await h.request(
    owner.token,
    "GET",
    `/api/google-calendar/callback?state=${canceledState}&error=access_denied`,
  );
  expect(canceled.headers.get("location")).toBe("/settings?google=connection_failed#settings-calendars");
  expect(
    (
      await h.request(owner.token, "GET", `/api/google-calendar/callback?state=${canceledState}&code=replayed`)
    ).headers.get("location"),
  ).toBe("/calendar?google=connection_failed");

  const failedState = await start();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("network unavailable");
    }),
  );
  expect(
    (await h.request(owner.token, "GET", `/api/google-calendar/callback?state=${failedState}&code=valid`)).headers.get(
      "location",
    ),
  ).toBe("/settings?google=connection_failed#settings-calendars");

  const connectedState = await start();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ refresh_token: "refresh-token", id_token: "id-token" });
      if (url.startsWith("https://oauth2.googleapis.com/tokeninfo"))
        return Response.json({
          aud: env.GOOGLE_CLIENT_ID,
          iss: "accounts.google.com",
          sub: "google-settings-sub",
          email: "settings@example.com",
          email_verified: true,
          exp: String(Math.floor(Date.now() / 1000) + 3600),
        });
      throw new Error("sync unavailable");
    }),
  );
  expect(
    (
      await h.request(owner.token, "GET", `/api/google-calendar/callback?state=${connectedState}&code=valid`)
    ).headers.get("location"),
  ).toBe("/settings?google=connected#settings-calendars");
  expect((await h.request(owner.token, "GET", "/api/google-calendar/status")).json.connected).toBe(true);
});
