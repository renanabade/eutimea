// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// #86/#89: no app, Termos e Privacidade abrem na aba interna do sistema e a tela fica onde estava.
const mocks = vi.hoisted(() => ({ native: true, open: vi.fn(async () => undefined) }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => mocks.native, getPlatform: () => "android" },
}));
vi.mock("@capacitor/browser", () => ({ Browser: { open: mocks.open } }));

const { LegalLink } = await import("../src/components/LegalLink");
let root: Root, host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.open.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function click(page: "terms" | "privacy") {
  await act(async () => root.render(createElement(LegalLink, { page }, "Termos")));
  const link = host.querySelector("a")!;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => {
    link.dispatchEvent(event);
  });
  return { link, event };
}

it("no app abre a página na aba interna, sem navegar o WebView", async () => {
  mocks.native = true;
  const { event } = await click("privacy");
  expect(event.defaultPrevented).toBe(true);
  expect(mocks.open).toHaveBeenCalledWith({ url: "https://eutimea.com/privacy" });
});

it("na web é um link comum", async () => {
  mocks.native = false;
  const { link, event } = await click("terms");
  expect(link.getAttribute("href")).toBe("/terms");
  expect(link.getAttribute("target")).toBeNull();
  expect(event.defaultPrevented).toBe(false);
  expect(mocks.open).not.toHaveBeenCalled();
});
