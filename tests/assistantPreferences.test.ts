import { afterEach, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { capability } from "../worker/assistant/catalog";
import { verifyResource } from "../worker/assistant/verify";
import type { Env } from "../worker/env";
let h: Harness;
afterEach(async () => {
  await h?.dispose();
});
it("shares account preference rules with settings without crossing accounts or premium entitlement", async () => {
  h = await makeHarness();
  const a = await h.createUser(),
    b = await h.createUser();
  const env = { DB: h.db, APP_ENV: "test" } as Env;
  const context = { env, userId: a.id, effectId: crypto.randomUUID(), timezone: "UTC" };
  const ui = await h.request(a.token, "PATCH", "/api/auth/me", { currency: "USD", color_mode: "dark" });
  expect(ui.status).toBe(200);
  const read = (await capability("account_preferences_read")!.execute({}, context)) as {
    currency: string;
    color_mode: string;
  };
  expect(read).toMatchObject({ currency: "USD", color_mode: "dark" });
  const changed = (await capability("account_preferences_update")!.execute(
    { currency: "EUR", theme: "tinta" },
    context,
  )) as { ok: boolean; data: unknown };
  expect(changed.ok).toBe(true);
  expect(await verifyResource(env, a.id, changed.data)).not.toBe(null);
  expect(await verifyResource(env, b.id, changed.data)).toBe(null);
  expect(
    await verifyResource(env, a.id, { kind: "account_preferences", id: a.id, expected: { currency: "BRL" } }),
  ).toBe(null);
  expect((await h.request(a.token, "GET", "/api/auth/me")).json.user).toMatchObject({
    currency: "EUR",
    theme: "tinta",
  });
  expect((await h.request(b.token, "GET", "/api/auth/me")).json.user.currency).not.toBe("EUR");
  const week = (await capability("account_preferences_update")!.execute({ week_start: 1 }, context)) as {
    ok: boolean;
    data: unknown;
  };
  expect(await verifyResource(env, a.id, week.data)).toMatchObject({ week_start: 1 });
  expect((await h.request(a.token, "PATCH", "/api/auth/me", { week_start: null })).json.user.week_start).toBe(null);
  expect((await h.request(a.token, "PATCH", "/api/auth/me", { week_start: 7 })).status).toBe(400);
  const denied = (await capability("account_preferences_update")!.execute({ theme: "aurora" }, context)) as {
    ok: boolean;
    error: string;
  };
  expect(denied).toMatchObject({ ok: false, error: "premium_required" });
  expect((await h.request(a.token, "GET", "/api/auth/me")).json.user.theme).toBe("tinta");
});
