import { afterEach, beforeAll, afterAll, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness;
const env = {
  GOOGLE_CLIENT_ID: "google-client-test",
  GOOGLE_CLIENT_SECRET: "google-secret-test",
  GOOGLE_TOKEN_KEK: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
};
const verifier = "a".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("hex");
beforeAll(async () => {
  h = await makeHarness(env);
});
afterAll(async () => {
  await h?.dispose();
});
afterEach(() => vi.unstubAllGlobals());

it("binds the native return to a single-use state, account and device proof without a Browser cookie", async () => {
  const owner = await h.createUser("Native calendar owner");
  const other = await h.createUser("Other account");
  const source = await h.request(owner.token, "POST", "/api/sources", {
    type: "calendar",
    title: "Synthetic calendar",
  });
  const sourceId = source.json.source.id as string;
  expect(
    (
      await h.request(owner.token, "POST", "/api/google-calendar/connect", {
        source_id: sourceId,
        native_challenge: "weak",
      })
    ).status,
  ).toBe(400);
  const connected = await h.request(owner.token, "POST", "/api/google-calendar/connect", {
    source_id: sourceId,
    native_challenge: challenge,
    return_to: "onboarding",
  });
  expect(connected.status).toBe(200);
  const state = new URL(connected.json.url).searchParams.get("state")!;
  expect(state).toMatch(/^native\.onboarding\./);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token")
        return Response.json({ refresh_token: "synthetic-refresh", id_token: "synthetic-id" });
      if (url.startsWith("https://oauth2.googleapis.com/tokeninfo"))
        return Response.json({
          aud: env.GOOGLE_CLIENT_ID,
          iss: "accounts.google.com",
          sub: "synthetic-sub",
          email: "synthetic@example.com",
          email_verified: true,
          exp: String(Math.floor(Date.now() / 1000) + 3600),
        });
      throw new Error("sync unavailable");
    }),
  );
  const callback = await h.request(
    null,
    "GET",
    `/api/google-calendar/callback?state=${encodeURIComponent(state)}&code=synthetic-code`,
  );
  expect(callback.status).toBe(302);
  const location = new URL(callback.headers.get("location")!);
  expect(location.protocol).toBe("com.eutimea.app:");
  expect(location.searchParams.get("state")).toBe(state);
  expect(location.searchParams.get("google_receipt")).toMatch(/^[a-f0-9]{64}$/);
  expect(location.href).not.toContain("synthetic-code");
  const receipt = location.searchParams.get("google_receipt")!;
  // Whoever opened the consent may not be whoever created the state: nothing is linked before the device's proof.
  expect(
    await h.db.prepare("SELECT 1 FROM google_calendar_connections WHERE user_id=?1").bind(owner.id).first(),
  ).toBeNull();
  const exchange = (token: string | null, proof: string) =>
    h.request(token, "POST", "/api/google-calendar/native-result", { receipt, verifier: proof });
  expect((await exchange(other.token, verifier)).status).toBe(404);
  expect((await exchange(owner.token, "b".repeat(64))).status).toBe(404);
  const accepted = await exchange(owner.token, verifier);
  expect(accepted.json).toEqual({ result: "connected", return_to: "onboarding" });
  expect((await exchange(owner.token, verifier)).status).toBe(404);
  expect((await h.request(owner.token, "GET", "/api/google-calendar/status")).json.connected).toBe(true);
  expect((await h.request(other.token, "GET", "/api/google-calendar/status")).json.connected).toBe(false);
  expect(
    (
      await h.request(
        null,
        "GET",
        `/api/google-calendar/callback?state=${encodeURIComponent(state)}&code=synthetic-code`,
      )
    ).headers.get("location"),
  ).toBe("/calendar?google=connection_failed");
});

it("returns a verified failure receipt on cancellation and rejects expired state", async () => {
  const user = await h.createUser("Native cancellation");
  const source = await h.request(user.token, "POST", "/api/sources", { type: "calendar", title: "Calendar" });
  const sourceId = source.json.source.id as string;
  const start = async () => {
    const response = await h.request(user.token, "POST", "/api/google-calendar/connect", {
      source_id: sourceId,
      native_challenge: challenge,
    });
    return new URL(response.json.url).searchParams.get("state")!;
  };
  const state = await start();
  const canceled = await h.request(
    null,
    "GET",
    `/api/google-calendar/callback?state=${encodeURIComponent(state)}&error=access_denied`,
  );
  const receipt = new URL(canceled.headers.get("location")!).searchParams.get("google_receipt")!;
  expect(
    (await h.request(user.token, "POST", "/api/google-calendar/native-result", { receipt, verifier })).json.result,
  ).toBe("connection_failed");
  const expired = await start();
  await h.db.prepare("UPDATE google_calendar_oauth_states SET expires_at=0 WHERE id=?1").bind(expired).run();
  expect(
    (
      await h.request(
        null,
        "GET",
        `/api/google-calendar/callback?state=${encodeURIComponent(expired)}&code=synthetic-code`,
      )
    ).headers.get("location"),
  ).toBe("/calendar?google=connection_failed");
});
