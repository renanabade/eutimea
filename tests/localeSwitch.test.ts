// @vitest-environment happy-dom
// tests/localeSwitch.test.ts — idioma aplicado × pedido × falho (#178 P1). `eut:locale`, `<html lang>`
// e o idioma do store só mudam quando o catálogo carregou; falha permite repetir o mesmo idioma;
// pedido antigo lento não passa por cima do mais novo; a conta só recebe o idioma confirmado aqui.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "../shared/types";

const patch = vi.fn();
vi.mock("../src/lib/api", () => ({ api: { patch: (...args: unknown[]) => patch(...args) } }));
vi.mock("../src/lib/auth", () => ({ ME_KEY: ["auth", "me"] }));

type Reply = () => Promise<Response>;
const ok: Reply = async () => new Response(JSON.stringify({ probe: "ok" }), { status: 200 });
const unavailable: Reply = async () => new Response("", { status: 503 });
let replies: Record<string, Reply> = {};

function deferred() {
  let release!: (reply: Reply) => void;
  const gate = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  return { reply: (() => gate.then((next) => next())) as Reply, release };
}

async function boot(saved = "pt") {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("eut:locale", saved);
  const i18n = await import("../src/i18n");
  const { useUIStore } = await import("../src/lib/store");
  await i18n.i18nReady;
  await Promise.resolve();
  return { i18n, useUIStore };
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  replies = {};
  patch.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const lang = /locales\/(\w\w)\//.exec(String(url))?.[1] ?? "";
      return (replies[lang] ?? ok)();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("troca de idioma", () => {
  it("falha do catálogo mantém o idioma aplicado e o eut:locale, e permite repetir o mesmo idioma", async () => {
    const { useUIStore } = await boot("pt");
    expect(useUIStore.getState().locale).toBe("pt");
    expect(document.documentElement.lang).toBe("pt");

    replies.it = unavailable;
    expect(await useUIStore.getState().setLocale("it")).toBe(false);
    expect(useUIStore.getState()).toMatchObject({ locale: "pt", pendingLocale: null, localeError: "it" });
    expect(localStorage.getItem("eut:locale")).toBe("pt");
    expect(document.documentElement.lang).toBe("pt");

    // de novo o MESMO idioma, sem passar por um terceiro, agora com a rede de volta
    replies.it = ok;
    expect(await useUIStore.getState().setLocale("it")).toBe(true);
    expect(useUIStore.getState()).toMatchObject({ locale: "it", pendingLocale: null, localeError: null });
    expect(localStorage.getItem("eut:locale")).toBe("it");
    expect(document.documentElement.lang).toBe("it");
  });

  it("a nova tentativa do aviso repete o idioma que falhou", async () => {
    const { useUIStore } = await boot("en");
    replies.de = unavailable;
    await useUIStore.getState().setLocale("de");
    replies.de = ok;
    expect(await useUIStore.getState().retryLocale()).toBe(true);
    expect(useUIStore.getState()).toMatchObject({ locale: "de", localeError: null });
    expect(localStorage.getItem("eut:locale")).toBe("de");
  });

  it("enquanto carrega, mostra o pedido como pendente sem trocar o idioma aplicado", async () => {
    const { useUIStore } = await boot("pt");
    const slow = deferred();
    replies.fr = slow.reply;
    const request = useUIStore.getState().setLocale("fr");
    expect(useUIStore.getState()).toMatchObject({ locale: "pt", pendingLocale: "fr", localeError: null });
    expect(localStorage.getItem("eut:locale")).toBe("pt");
    expect(document.documentElement.lang).toBe("pt");
    slow.release(ok);
    expect(await request).toBe(true);
    expect(useUIStore.getState()).toMatchObject({ locale: "fr", pendingLocale: null });
  });

  it.each([
    ["sucesso", ok],
    ["falha", unavailable],
  ] as const)("pedido antigo lento (de, %s) não sobrescreve a escolha mais nova (fr)", async (_label, late) => {
    const { useUIStore } = await boot("pt");
    const slow = deferred();
    replies.de = slow.reply;
    const old = useUIStore.getState().setLocale("de");
    expect(await useUIStore.getState().setLocale("fr")).toBe(true);
    slow.release(late);
    expect(await old).toBe(false);
    expect(useUIStore.getState()).toMatchObject({ locale: "fr", pendingLocale: null, localeError: null });
    expect(localStorage.getItem("eut:locale")).toBe("fr");
    expect(document.documentElement.lang).toBe("fr");
  });

  it("rota /en exibe a landing em inglês sem apagar a escolha salva", async () => {
    window.history.replaceState({}, "", "/en");
    try {
      const { useUIStore } = await boot("de");
      expect(useUIStore.getState().locale).toBe("en");
      expect(localStorage.getItem("eut:locale")).toBe("de");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });
});

describe("sincronização com a conta (/auth/me)", () => {
  const user = { id: "conta-sintetica", locale: "pt", theme: "tinta", color_mode: "auto" } as unknown as User;

  async function mountSync() {
    const { useSyncPreferences } = await import("../src/lib/syncPrefs");
    const host = document.createElement("div");
    const root = createRoot(host);
    const Probe = () => {
      useSyncPreferences(user);
      return null;
    };
    await act(async () => root.render(createElement(Probe)));
    return async () => {
      await act(async () => root.unmount());
    };
  }

  it("não envia à conta um idioma cujo catálogo não carregou e guarda a pendência", async () => {
    const { useUIStore } = await boot("pt");
    localStorage.setItem("eut:locale-pending", "it");
    replies.it = unavailable;
    const unmount = await mountSync();
    await vi.waitFor(() => expect(useUIStore.getState().localeError).toBe("it"));
    expect(patch).not.toHaveBeenCalled();
    expect(localStorage.getItem("eut:locale-pending")).toBe("it");
    expect(localStorage.getItem("eut:locale")).toBe("pt");
    await unmount();
  });

  it("envia só depois de aplicar o catálogo e limpa a pendência quando a conta confirma", async () => {
    const { useUIStore } = await boot("pt");
    localStorage.setItem("eut:locale-pending", "it");
    const slow = deferred();
    replies.it = slow.reply;
    patch.mockResolvedValue({ user: { ...user, locale: "it" } });
    const unmount = await mountSync();
    expect(patch).not.toHaveBeenCalled();
    slow.release(ok);
    await vi.waitFor(() => expect(patch).toHaveBeenCalledWith("/auth/me", { locale: "it" }));
    expect(useUIStore.getState().locale).toBe("it");
    await vi.waitFor(() => expect(localStorage.getItem("eut:locale-pending")).toBeNull());
    await unmount();
  });

  it("falha no PATCH preserva a pendência e o idioma escolhido", async () => {
    const { useUIStore } = await boot("pt");
    localStorage.setItem("eut:locale-pending", "fr");
    patch.mockRejectedValue(new Error("offline"));
    const unmount = await mountSync();
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(localStorage.getItem("eut:locale-pending")).toBe("fr");
    expect(useUIStore.getState().locale).toBe("fr");
    expect(localStorage.getItem("eut:locale")).toBe("fr");
    await unmount();
  });
});
