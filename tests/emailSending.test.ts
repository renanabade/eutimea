import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import { sendEmail } from "../worker/lib/email";

const message = { to: "synthetic@example.com", subject: "Código de acesso", text: "Código sintético: 123456" };
const env = (values: Record<string, unknown> = {}) => ({ APP_ENV: "production", ...values }) as unknown as Env;

afterEach(() => vi.restoreAllMocks());

describe("transactional sending through Cloudflare", () => {
  it("sends the content through the binding with the Eutimea sender and confirms acceptance", async () => {
    const send = vi.fn(async () => ({ messageId: "synthetic-message-id" }));
    const sent = await sendEmail(env({ EMAIL: { send } }), message);
    expect(sent).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      ...message,
      from: { email: "no-reply@eutimea.com", name: "eutimea" },
    });
  });

  it("respects the configured sender address", async () => {
    const send = vi.fn(async () => ({ messageId: "synthetic-message-id" }));
    await sendEmail(env({ EMAIL: { send }, EMAIL_FROM_ADDRESS: "hello@example.com" }), message);
    expect(send).toHaveBeenCalledWith({ ...message, from: { email: "hello@example.com", name: "eutimea" } });
  });

  it("fails without throwing or exposing the content when the provider rejects", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => {
      throw new Error(`provider failure ${message.to} ${message.text}`);
    });
    expect(await sendEmail(env({ EMAIL: { send } }), message)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain(message.to);
    expect(JSON.stringify(error.mock.calls)).not.toContain(message.text);
  });

  it("does not declare success without a provider receipt", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => ({ messageId: "" }));
    expect(await sendEmail(env({ EMAIL: { send } }), message)).toBe(false);
  });

  it("production without a binding fails without printing the email", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendEmail(env(), message)).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it("the old Resend key does not activate external sending", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));
    expect(await sendEmail(env({ RESEND_API_KEY: "synthetic-legacy-key" }), message)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["development", "test"])("keeps local simulation in %s without configuration", async (APP_ENV) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await sendEmail(env({ APP_ENV }), message)).toBe(true);
    expect(log).toHaveBeenCalled();
  });
});
