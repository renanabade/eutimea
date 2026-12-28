// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourceItem } from "../shared/types";
import type { SourceWithItems } from "../src/lib/sources";
import { ShoppingSource } from "../src/features/source/ShoppingSource";

const writes = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }) }));
// Only replace persistence and unrelated account/completion hooks. React, input events,
// normalization and the complete shopping editor run normally.
vi.mock("../src/lib/sources", () => ({
  useUpdateItem: () => ({ mutate: writes.save, mutateAsync: writes.save }),
  useAddItem: () => ({ isPending: false }),
  useDeleteItem: () => ({ mutate: vi.fn() }),
  useDeleteItems: () => ({ mutate: vi.fn() }),
}));
vi.mock("../src/lib/auth", () => ({ useAuth: () => ({ data: { currency: "BRL" } }) }));
vi.mock("../src/lib/completion", () => ({
  useDoneKeys: () => ({ data: new Set() }),
  useToggleCompletion: () => ({ mutate: vi.fn() }),
}));
vi.mock("../src/lib/whoMarked", () => ({ useWhoMarked: () => () => null }));

const initial: SourceItem = {
  id: "milk",
  source_id: "shopping",
  user_id: "synthetic",
  kind: "item",
  title: "Leite integral",
  payload: { preco: 5, qtde: 1 },
  position: 0,
  hidden: false,
};
let root: Root, host: HTMLDivElement;
let server: SourceItem;
let requests: { item: SourceItem; resolve: () => void; reject: () => void }[];
async function render(item = initial) {
  const source: SourceWithItems = {
    id: "shopping",
    user_id: "synthetic",
    type: "shopping",
    title: "Lista sintética",
    icon: null,
    color: null,
    config: {},
    position: 0,
    hidden: false,
    category_ids: [],
    scenario_id: null,
    items: [item],
  };
  await act(async () => root.render(createElement(ShoppingSource, { source })));
}
function input(field: "title" | "price" | "qty") {
  return host.querySelector<HTMLInputElement>(
    field === "title" ? ".src-shop-name-input" : `input[inputmode='${field === "price" ? "decimal" : "numeric"}']`,
  )!;
}
async function change(field: "title" | "price" | "qty", value: string) {
  await act(async () => {
    const node = input(field);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function blur(field: "title" | "price" | "qty") {
  await act(async () => input(field).dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
}
async function ack(index: number, props = true) {
  await act(async () => requests[index]!.resolve());
  if (props) await render(requests[index]!.item);
}
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  server = structuredClone(initial);
  requests = [];
  writes.save.mockReset().mockImplementation(
    (body: { title: string; payload: SourceItem["payload"] }) =>
      new Promise((resolve, reject) => {
        const item = { ...initial, title: body.title, payload: body.payload };
        requests.push({
          item,
          resolve: () => {
            server = item;
            resolve({ item, local: false });
          },
          reject: () => reject(new Error("synthetic write failure")),
        });
      }),
  );
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>(".src-shop-rowedit")!.click());
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("preserves name, price and quantity across rapid blurs with delayed props", async () => {
  await change("title", "Leite teste rápido B");
  await blur("title");
  await change("price", "6,75");
  await blur("price");
  await change("qty", "3");
  await blur("qty");
  expect(input("title").value).toBe("Leite teste rápido B");
  expect(input("price").value).toBe("6,75");
  expect(input("qty").value).toBe("3");
  // Resolving in invocation order also covers an editor that serializes writes.
  for (let i = 0; i < requests.length; i++) await ack(i);
  expect(server.title).toBe("Leite teste rápido B");
  expect(server.payload).toEqual({ preco: 6.75, qtde: 3 });
});

it("keeps a newer uncommitted draft when an intermediate acknowledgement arrives", async () => {
  await change("title", "Leite novo");
  await blur("title");
  await change("price", "6,7");
  await ack(0);
  expect(input("title").value).toBe("Leite novo");
  expect(input("price").value).toBe("6,7");
  await change("price", "6,75");
  await blur("price");
  await ack(1);
  expect(server.payload).toEqual({ preco: 6.75, qtde: 1 });
});

it("accepts a legitimate external update when no draft is pending", async () => {
  await render({ ...initial, title: "Leite externo", payload: { preco: 8, qtde: 4 } });
  expect(input("title").value).toBe("Leite externo");
  expect(input("price").value).toBe("8");
  expect(input("qty").value).toBe("4");
  expect(requests).toHaveLength(0);
});

it("serializes writes so a slower old save cannot overwrite the latest revision", async () => {
  await change("title", "Leite novo");
  await blur("title");
  await change("price", "7,50");
  await blur("price");
  await change("qty", "2");
  await blur("qty");
  expect(requests).toHaveLength(1);
  await ack(0, false);
  expect(requests).toHaveLength(2);
  // Even props from before the first write and its delayed acknowledgement are harmless.
  await render(initial);
  await render(requests[0]!.item);
  expect(input("price").value).toBe("7,5");
  expect(input("qty").value).toBe("2");
  await ack(1, false);
  await render(requests[0]!.item);
  expect(input("qty").value).toBe("2");
  await render(server);
  expect(server.title).toBe("Leite novo");
  expect(server.payload).toEqual({ preco: 7.5, qtde: 2 });
  await render({ ...server, title: "Mudança compartilhada", payload: { preco: 9, qtde: 5 } });
  expect(input("title").value).toBe("Mudança compartilhada");
  expect(input("price").value).toBe("9");
});

it("retains drafts after a rejected write and stops queued writes until explicit retry", async () => {
  await change("title", "Leite revisão");
  await blur("title");
  await change("price", "6,75");
  await blur("price");
  await change("qty", "3");
  await act(async () => requests[0]!.reject());
  await render({ ...initial, title: "Mudança externa durante falha" });
  expect(input("title").value).toBe("Leite revisão");
  expect(input("price").value).toBe("6,75");
  expect(input("qty").value).toBe("3");
  expect(requests).toHaveLength(1);
  expect(server).toEqual(initial);
  await blur("qty");
  await ack(1);
  expect(server.title).toBe("Leite revisão");
  expect(server.payload).toEqual({ preco: 6.75, qtde: 3 });
});

it("waits for the latest blur before Done closes the editor and keeps it open on failure", async () => {
  await change("title", "Leite revisão");
  await blur("title");
  await act(async () => host.querySelector<HTMLButtonElement>(".src-shop-editdone")!.click());
  expect(input("title")).not.toBeNull();
  await act(async () => requests[0]!.reject());
  expect(input("title").value).toBe("Leite revisão");
  await act(async () => host.querySelector<HTMLButtonElement>(".src-shop-editdone")!.click());
  await ack(1);
  expect(host.querySelector(".src-shop-edit")).toBeNull();
  expect(server.title).toBe("Leite revisão");
});

it("preserves Enter normalization and can finish an unchanged edit", async () => {
  await change("price", "06,75");
  await act(async () => {
    input("price").focus();
    input("price").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(input("price").value).toBe("6,75");
  await ack(0);
  await change("qty", "01");
  await blur("qty");
  expect(input("qty").value).toBe("1");
  await act(async () => host.querySelector<HTMLButtonElement>(".src-shop-editdone")!.click());
  expect(host.querySelector(".src-shop-edit")).toBeNull();
  expect(server.payload).toEqual({ preco: 6.75, qtde: 1 });
});

it("does not let a pending Done discard text typed after it was clicked", async () => {
  await change("title", "Leite novo");
  await blur("title");
  await act(async () => host.querySelector<HTMLButtonElement>(".src-shop-editdone")!.click());
  await change("price", "8,2");
  await ack(0);
  expect(input("price").value).toBe("8,2");
});
