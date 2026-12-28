// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { TaskRecovery } from "../src/features/tasks/TaskRecovery";
import { TaskLocalError, type PendingTaskChange } from "../src/features/tasks/local/store";
import type { TaskRuntime } from "../src/features/tasks/local/runtime";
import pt from "../src/i18n/locales/pt/common.json";

let root: Root;
let host: HTMLDivElement;
const i18n = createInstance();
await i18n.init({ lng: "pt", resources: { pt: { translation: pt } }, interpolation: { escapeValue: false } });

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

describe("TaskRecovery UI fail-closed without Web Locks", () => {
  it("shows a recoverable error and preserves the queue when reviewRecovery rejects with web_locks_required_for_recovery", async () => {
    const blockedEntry: PendingTaskChange = {
      operationId: "op-blocked-1",
      change: { type: "item.delete", id: "item-1", source_id: "src-1" },
      at: "2026-11-24T00:00:00Z",
      problem: "conflict",
      before: null,
      baseVersion: 1,
      dependsOn: null,
      wire: null,
      receiptVersion: null,
    };
    const pending = vi.fn(async () => [blockedEntry]);
    const reviewRecovery = vi.fn(async () => {
      throw new TaskLocalError("web_locks_required_for_recovery");
    });
    const resolve = vi.fn();
    const refresh = vi.fn(async () => {});
    const synchronize = vi.fn(async () => {});
    const onClose = vi.fn();
    const connection = { ready: true, pending: 1, blocked: 1, syncing: false, online: true, revision: 1, error: null };
    const runtime = {
      subscribe: () => () => {},
      snapshot: () => connection,
      store: async () => ({ pending, reviewRecovery, resolve }),
      refresh,
      synchronize,
    } as unknown as TaskRuntime;

    await act(async () => {
      root.render(createElement(I18nextProvider, { i18n }, createElement(TaskRecovery, { runtime, onClose })));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(pt["tasks.recovery.browserUnavailable"]);
    expect(document.body.textContent).not.toContain(pt["tasks.recovery.empty"]);
    expect(reviewRecovery).toHaveBeenCalledWith("op-blocked-1");
    expect(resolve).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(synchronize).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(await pending()).toHaveLength(1);
  });
});
