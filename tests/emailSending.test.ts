import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import { sendEmail } from "../worker/lib/email";

const message = { to: "synthetic@example.com", subject: "Código de acesso", text: "Código sintético: 123456" };
const env = (values: Record<string, unknown> = {}) => ({ APP_ENV: "production", ...values }) as unknown as Env;

afterEach(() => vi.restoreAllMocks());

describe("envio transacional pela Cloudflare", () => {
  it("envia o conteúdo pelo binding com remetente do Eutimea e confirma a aceitação", async () => {
    const send = vi.fn(async () => ({ messageId: "synthetic-message-id" }));
    const sent = await sendEmail(env({ EMAIL: { send } }), message);
    expect(sent).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      ...message,
      from: { email: "no-reply@eutimea.com", name: "eutimea" },
    });
  });

  it("respeita o endereço remetente configurado", async () => {
    const send = vi.fn(async () => ({ messageId: "synthetic-message-id" }));
    await sendEmail(env({ EMAIL: { send }, EMAIL_FROM_ADDRESS: "hello@example.com" }), message);
    expect(send).toHaveBeenCalledWith({ ...message, from: { email: "hello@example.com", name: "eutimea" } });
  });

  it("falha sem lançar ou expor o conteúdo quando o provedor rejeita", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => {
      throw new Error(`provider failure ${message.to} ${message.text}`);
    });
    expect(await sendEmail(env({ EMAIL: { send } }), message)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain(message.to);
    expect(JSON.stringify(error.mock.calls)).not.toContain(message.text);
  });

  it("não declara sucesso sem um recibo do provedor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => ({ messageId: "" }));
    expect(await sendEmail(env({ EMAIL: { send } }), message)).toBe(false);
  });

  it("produção sem binding falha sem imprimir o e-mail", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendEmail(env(), message)).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it("a chave antiga do Resend não ativa envio externo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));
    expect(await sendEmail(env({ RESEND_API_KEY: "synthetic-legacy-key" }), message)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["development", "test"])("mantém a simulação local em %s sem configuração", async (APP_ENV) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await sendEmail(env({ APP_ENV }), message)).toBe(true);
    expect(log).toHaveBeenCalled();
  });
});
