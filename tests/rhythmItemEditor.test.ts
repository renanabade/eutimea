// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { RhythmItemEditor } from "../src/features/source/RhythmSource";
import type { SourceItem } from "../shared/types";
import en from "../src/i18n/locales/en/common.json";

const item = {
  id: "synthetic-practice",
  source_id: "synthetic-rhythm",
  title: "Stretch",
  kind: "slot",
  position: 2,
  hidden: false,
  payload: { dow: [1, 3, 0], moment: "noite", time: "00:05", note: "retained detail" },
} as SourceItem;
let root: Root;
let host: HTMLDivElement;
const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(onSave = vi.fn(async () => {}), onClose = vi.fn()) {
  await act(async () =>
    root.render(createElement(I18nextProvider, { i18n }, createElement(RhythmItemEditor, { item, onSave, onClose }))),
  );
  return {
    onSave,
    onClose,
    time: host.querySelector<HTMLInputElement>('input[type="time"]')!,
    title: host.querySelector<HTMLInputElement>('input:not([type="time"])')!,
  };
}
async function clickSave() {
  await act(async () => host.querySelector<HTMLButtonElement>(".src-wl-ok")!.click());
}
async function enter(title: HTMLInputElement) {
  await act(async () => title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}
async function change(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it.each(["click", "Enter"])("blocks a native partial time on %s and keeps a recoverable draft", async (trigger) => {
  const { onSave, title, time } = await render();
  // DOM emulation cannot produce native segmented input. Supply only its observed
  // boundary state (empty value + badInput), then exercise the real editor.
  await change(time, "");
  Object.defineProperty(time, "validity", { configurable: true, value: { valid: false, badInput: true } });
  if (trigger === "click") await clickSave();
  else await enter(title);
  expect(onSave).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/complete|clear/i);
  expect(time.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(time);
  expect(title.value).toBe("Stretch");
  expect(host.querySelector(".src-wl-itemedit")).not.toBeNull();
  Object.defineProperty(time, "validity", { configurable: true, value: { valid: true, badInput: false } });
  await change(time, "23:55");
  await clickSave();
  expect(onSave).toHaveBeenCalledExactlyOnceWith("Stretch", {
    dow: [1, 3, 0],
    moment: "noite",
    time: "23:55",
    note: "retained detail",
  });
  expect(time.hasAttribute("aria-invalid")).toBe(false);
});

it.each(["00:05", "21:30", "23:55", ""])(
  "submits valid optional time %j without losing other payload fields",
  async (value) => {
    const { time, onSave } = await render();
    await change(time, value);
    await clickSave();
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Stretch", {
      dow: [1, 3, 0],
      moment: "noite",
      note: "retained detail",
      ...(value ? { time: value } : {}),
    });
  },
);

it("keeps a corrected draft after a save rejection and retries the same payload", async () => {
  const onSave = vi
    .fn<(...args: [string, Record<string, unknown>]) => Promise<void>>()
    .mockRejectedValueOnce(new Error("local write failed"))
    .mockResolvedValue(undefined);
  const { time } = await render(onSave);
  await change(time, "21:30");
  await clickSave();
  expect(time.value).toBe("21:30");
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/still here/i);
  await clickSave();
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(onSave.mock.calls[1]).toEqual([
    "Stretch",
    { dow: [1, 3, 0], moment: "noite", time: "21:30", note: "retained detail" },
  ]);
});

it("cancels a partial draft without saving", async () => {
  const { time, onSave, onClose } = await render();
  await change(time, "");
  await act(async () => host.querySelector<HTMLButtonElement>(".src-wl-cancel")!.click());
  expect(onSave).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});
