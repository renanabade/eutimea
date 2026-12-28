// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickAdd } from "../src/components/QuickAdd";
import { addItemSchema } from "../shared/schemas";
import en from "../src/i18n/locales/en/common.json";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => (en as Record<string, string>)[key] ?? key,
  }),
}));

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function open(onAdd: (title: string) => Promise<unknown>, pending = false) {
  await act(async () => root.render(createElement(QuickAdd, { placeholder: "Capture", onAdd, pending })));
  await act(async () => container.querySelector("button")!.click());
}
const input = () => container.querySelector("input")!;
async function edit(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  await act(async () =>
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("HOJE-001: quick capture preserves unsaved input", () => {
  it.each([281, 350])("keeps all %i characters editable and explains the limit", async (length) => {
    const saved: string[] = [];
    await open(async (title) => {
      addItemSchema.parse({ title });
      saved.push(title);
    });
    const draft = "x".repeat(length);
    await edit(draft);
    await submit();
    expect(input().value).toBe(draft);
    expect(saved).toEqual([]);
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("280");
    expect(input().getAttribute("aria-describedby")).toBe(alert.id);
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input());
  });

  it("saves all 280 trimmed characters and only then clears the draft", async () => {
    const save = deferred(),
      saved: string[] = [];
    await open(async (title) => {
      addItemSchema.parse({ title });
      await save.promise;
      saved.push(title);
    });
    const title = "a".repeat(280);
    await edit(`  ${title}  `);
    await submit();
    expect(input().value).toBe(`  ${title}  `);
    expect(saved).toEqual([]);
    await act(async () => save.resolve());
    expect(saved).toEqual([title]);
    expect(input().value).toBe("");
  });

  it("keeps a failed local write recoverable and retry creates exactly one item", async () => {
    let fail = true;
    const saved: string[] = [];
    await open(async (title) => {
      if (fail) throw new Error("synthetic local write failure");
      saved.push(title);
    });
    await edit("Recoverable capture");
    await submit();
    expect(input().value).toBe("Recoverable capture");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("try again");
    expect(saved).toEqual([]);
    fail = false;
    await submit();
    expect(saved).toEqual(["Recoverable capture"]);
    expect(input().value).toBe("");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("ignores repeated submissions before the pending render can disable the button", async () => {
    const save = deferred(),
      saved: string[] = [];
    await open(async (title) => {
      await save.promise;
      saved.push(title);
    });
    await edit("Only once");
    await act(async () => {
      const form = container.querySelector("form")!;
      for (let i = 0; i < 3; i++) form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    await act(async () => save.resolve());
    expect(saved).toEqual(["Only once"]);
  });

  it("does not clear any newer edit when an earlier save completes, even an identical edit", async () => {
    const save = deferred();
    await open(async () => save.promise);
    await edit("First capture");
    await submit();
    await edit("New draft");
    await edit("First capture");
    await act(async () => save.resolve());
    expect(input().value).toBe("First capture");
  });

  it("honors pending supplied by an existing consumer", async () => {
    const saved: string[] = [];
    await open(async (title) => {
      saved.push(title);
    }, true);
    await edit("Wait for the consumer");
    await submit();
    expect(saved).toEqual([]);
    expect(input().value).toBe("Wait for the consumer");
  });

  it("catches a synchronous validation failure without losing the editable draft", async () => {
    await open((title) => {
      addItemSchema.parse({ title, kind: "x".repeat(33) });
      return Promise.resolve();
    });
    await edit("Validation can still fail in the consumer");
    await submit();
    expect(input().value).toBe("Validation can still fail in the consumer");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("try again");
  });

  it("keeps a newer draft after an earlier write rejects and enables retry", async () => {
    const save = deferred();
    await open(async () => save.promise);
    await edit("Earlier capture");
    await submit();
    await edit("Newer draft");
    await act(async () => save.reject(new Error("synthetic persistence failure")));
    expect(input().value).toBe("Newer draft");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });
});
