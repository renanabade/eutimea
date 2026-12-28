import { expect, it } from "vitest";
import { makeHarness } from "./helpers/worker";

// The email link token travels in the fragment: the browser does not send it to the Worker, so it does not show in
// request logs (which store the full URL of 100% of calls).
it("the confirmation link carries the token in the fragment, and that token confirms the email", async () => {
  let text = "";
  const h = await makeHarness({
    EMAIL: {
      send: async (message: { text: string }) => {
        text = message.text;
        return { messageId: "m" };
      },
    },
  });
  try {
    const user = await h.createUser("Link", { emailVerified: false });
    await h.db
      .prepare(
        "INSERT INTO auth_identities (id, user_id, provider, provider_uid, email) VALUES (?1, ?2, 'password', 'link@exemplo.com', 'link@exemplo.com')",
      )
      .bind(`ai-${user.id}`, user.id)
      .run();
    expect((await h.request(user.token, "POST", "/api/auth/verify/request")).status).toBe(200);
    const link = new URL(text.match(/https?:\/\/\S+\/verify-email\S*/)![0]);
    expect(link.search).toBe("");
    const token = new URLSearchParams(link.hash.slice(1)).get("token");
    expect(token).toMatch(/^[a-f0-9-]{40,}$/);
    expect((await h.request(null, "POST", "/api/auth/verify/confirm", { token })).status).toBe(200);
  } finally {
    await h.dispose();
  }
});
