// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourceItem } from "../shared/types";
import { DelInline, EditableItem, QuickAddInline } from "../src/features/source/SourceItemControls";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const click = async (selector: string) => act(async () => (host.querySelector(selector) as HTMLButtonElement).click());
const fill = async (value: string) =>
  act(async () => {
    const input = host.querySelector('input:not([type="checkbox"])')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const submit = () =>
  host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

it("keeps a rejected rename editable without saving on blur and restores focus on cancel", async () => {
  const onRename = vi.fn().mockRejectedValue(new Error("offline"));
  await act(async () =>
    root.render(
      createElement(EditableItem, {
        item: { id: "synthetic-item", title: "Original" } as SourceItem,
        done: false,
        color: "blue",
        onToggle: vi.fn(),
        onRename,
        onDelete: vi.fn(),
      }),
    ),
  );
  await click('[aria-label="source.renameItem"]');
  await fill("Changed");
  await act(async () =>
    host.querySelector('input:not([type="checkbox"])')!.dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
  );
  expect(onRename).not.toHaveBeenCalled();
  await act(async () => {
    submit();
  });
  expect(onRename).toHaveBeenCalledWith("Changed");
  expect((host.querySelector('input:not([type="checkbox"])') as HTMLInputElement).value).toBe("Changed");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("source.changeError");
  await click('form button[type="button"]');
  expect(host.querySelector("form")).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('[aria-label="source.renameItem"]'));
});

it("awaits addition once, keeps its failed draft, and allows retry", async () => {
  let reject!: (reason: Error) => void;
  const onAdd = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValue(undefined);
  await act(async () => root.render(createElement(QuickAddInline, { placeholder: "Add item", pending: false, onAdd })));
  await click("button");
  await fill("Draft");
  await act(async () => {
    submit();
    submit();
  });
  expect(onAdd).toHaveBeenCalledTimes(1);
  expect((host.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => reject(new Error("offline")));
  expect((host.querySelector("input") as HTMLInputElement).value).toBe("Draft");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => {
    submit();
  });
  expect(onAdd).toHaveBeenCalledTimes(2);
  expect(host.querySelector("form")).toBeNull();
  expect(document.activeElement).toBe(host.querySelector("button"));
});

it("awaits deletion once and keeps the confirmation available after rejection", async () => {
  let reject!: (reason: Error) => void;
  const onDelete = vi.fn(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  await act(async () => root.render(createElement(DelInline, { onDelete })));
  await click("button");
  await act(async () => {
    const button = host.querySelector(".src-del-confirm-yes") as HTMLButtonElement;
    button.click();
    button.click();
  });
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect((host.querySelector(".src-del-confirm-no") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => reject(new Error("offline")));
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await click(".src-del-confirm-no");
  expect(document.activeElement).toBe(host.querySelector('[aria-label="source.deleteItem"]'));
});
