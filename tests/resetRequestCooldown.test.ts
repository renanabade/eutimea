import { expect, it } from "vitest";
import { makeHarness } from "./helpers/worker";

// The public "forgot password" route cannot become an email cannon against a mailbox: one link per account every
// few minutes, however many IPs the request comes from. The response does not change.
it("repeated reset requests send one email per account within the interval", async () => {
  const sent: string[] = [];
  const h = await makeHarness({
    EMAIL: {
      send: async (message: { to: string }) => {
        sent.push(message.to);
        return { messageId: "m" };
      },
    },
  });
  const settle = async (expected: number) => {
    for (let i = 0; i < 50 && sent.length < expected; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
  };
  try {
    const user = await h.createUser("Reset");
    await h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, 'password', 'reset@exemplo.com', 'reset@exemplo.com')",
      )
      .bind(`ai-${user.id}`, user.id)
      .run();
    const ask = (ip: string) =>
      h.request(null, "POST", "/api/auth/reset/request", { email: "reset@exemplo.com" }, { "CF-Connecting-IP": ip });
    expect((await ask("203.0.113.1")).json).toEqual({ ok: true });
    await settle(1);
    expect((await ask("203.0.113.2")).json).toEqual({ ok: true });
    expect((await ask("203.0.113.3")).json).toEqual({ ok: true });
    await settle(2);
    expect(sent).toEqual(["reset@exemplo.com"]);
    await h.db
      .prepare("UPDATE auth_tokens SET created_at = created_at - 180000 WHERE user_id = ?1 AND purpose = 'reset'")
      .bind(user.id)
      .run();
    await ask("203.0.113.4");
    await settle(2);
    expect(sent).toHaveLength(2);
  } finally {
    await h.dispose();
  }
});
