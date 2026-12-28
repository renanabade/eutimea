import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";
import { reminderDue, runPushReminders } from "../worker/pushReminders";
import { isPushEndpoint } from "../worker/lib/webPush";
import type { Env } from "../worker/env";

let h: Harness;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
});

async function vapid() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    VAPID_PUBLIC_KEY: Buffer.from(raw).toString("base64url"),
    VAPID_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)),
  };
}
const FCM = "https://fcm.googleapis.com/fcm/send/abc123";

describe("daily reminder by web push (#73)", () => {
  it("only accepts an address of a known push service", () => {
    expect(isPushEndpoint(FCM)).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/QAbc")).toBe(true);
    expect(isPushEndpoint("https://evil.example/push")).toBe(false);
    expect(isPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
  });

  it("due only within the 10-minute window, on the habit's days and once a day, in the account's time zone", () => {
    const now = new Date("2026-11-02T23:05:00Z"); // Monday, 20:05 in São Paulo
    const zone = "America/Sao_Paulo";
    expect(reminderDue({ remind_at: "20:00", dow: [], last_sent_day: null }, now, zone)).toBe("2026-11-02");
    expect(reminderDue({ remind_at: "20:00", dow: [1], last_sent_day: null }, now, zone)).toBe("2026-11-02");
    expect(reminderDue({ remind_at: "20:00", dow: [2], last_sent_day: null }, now, zone)).toBeNull();
    expect(reminderDue({ remind_at: "19:50", dow: [], last_sent_day: null }, now, zone)).toBeNull();
    expect(reminderDue({ remind_at: "20:10", dow: [], last_sent_day: null }, now, zone)).toBeNull();
    expect(reminderDue({ remind_at: "20:00", dow: [], last_sent_day: "2026-11-02" }, now, zone)).toBeNull();
  });

  it("without keys offers nothing; with keys saves, sends once with no content and deletes the expired subscription", async () => {
    h = await makeHarness();
    const user = await h.createUser();
    expect((await h.request(user.token, "GET", "/api/push/key")).json).toEqual({ key: null });
    await h.dispose();

    const keys = await vapid();
    h = await makeHarness(keys);
    const owner = await h.createUser(),
      other = await h.createUser();
    expect((await h.request(owner.token, "GET", "/api/push/key")).json.key).toBe(keys.VAPID_PUBLIC_KEY);
    expect(
      (
        await h.request(owner.token, "POST", "/api/push/subscribe", {
          endpoint: "https://evil.example/x",
          remind_at: "20:00",
          dow: [],
        })
      ).status,
    ).toBe(400);
    expect(
      (await h.request(owner.token, "POST", "/api/push/subscribe", { endpoint: FCM, remind_at: "20:00", dow: [1] }))
        .status,
    ).toBe(200);
    const gone = "https://updates.push.services.mozilla.com/wpush/v2/gone";
    expect(
      (await h.request(owner.token, "POST", "/api/push/subscribe", { endpoint: gone, remind_at: "20:00", dow: [1] }))
        .status,
    ).toBe(200);
    await h.db.prepare("UPDATE users SET time_zone='America/Sao_Paulo' WHERE id=?1").bind(owner.id).run();

    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(null, { status: url === gone ? 410 : 201 });
      }),
    );
    const env = { DB: h.db, ...keys } as unknown as Env;
    const now = new Date("2026-11-02T23:03:00Z");
    expect(await runPushReminders(env, now)).toBe(1);
    expect(calls.map((c) => c.url).sort()).toEqual([FCM, gone].sort());
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    expect(calls[0]!.init.body).toBeUndefined();
    // The expired one is removed; the second run on the same day does not send again.
    expect(
      (await h.db.prepare("SELECT endpoint FROM push_subscriptions WHERE user_id=?1").bind(owner.id).all()).results,
    ).toEqual([{ endpoint: FCM }]);
    expect(await runPushReminders(env, new Date("2026-11-02T23:08:00Z"))).toBe(0);

    // Another account does not turn off anyone's subscription; turning off the last one erases the schedule.
    await h.request(other.token, "DELETE", "/api/push/subscribe", { endpoint: FCM });
    expect(
      (await h.db
        .prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE user_id=?1")
        .bind(owner.id)
        .first<{ n: number }>())!.n,
    ).toBe(1);
    expect((await h.request(owner.token, "DELETE", "/api/push/subscribe", { endpoint: FCM })).status).toBe(204);
    expect(await h.db.prepare("SELECT 1 FROM push_daily_reminders WHERE user_id=?1").bind(owner.id).first()).toBeNull();
  });
});
