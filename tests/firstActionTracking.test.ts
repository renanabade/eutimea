import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { User } from "../shared/types";
const post = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("../src/lib/api", () => ({ api: { post } }));
import {
  actionMetric,
  chooseFirstAction,
  dismissFirstAction,
  firstActionWritten,
  readFirstAction,
  clearFirstAction,
} from "../src/lib/firstAction";

const user = { id: "synthetic-first-action", product_metrics_enabled: true } as User;
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { onLine: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-27T12:00:00Z"));
  post.mockClear();
  clearFirstAction(user.id);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("dismissing setup guidance does not dismiss the first saved result", () => {
  chooseFirstAction(user, "rhythm");
  dismissFirstAction(user.id);
  expect(readFirstAction(user.id)?.dismissed).toBe(true);
  firstActionWritten(user, "rhythm", false);
  expect(readFirstAction(user.id)?.dismissed).toBe(true);
  firstActionWritten(user, "rhythm");
  expect(readFirstAction(user.id)?.dismissed).toBe(false);
  dismissFirstAction(user.id);
  firstActionWritten(user, "rhythm");
  expect(readFirstAction(user.id)?.dismissed).toBe(true);
});

test("choice and edits do not claim first creation; later-day return requires a successful write", () => {
  chooseFirstAction(user, "task");
  firstActionWritten(user, "rhythm");
  firstActionWritten(user, "task", false);
  expect(readFirstAction(user.id)?.createdOn).toBeUndefined();
  expect(post.mock.calls.map((call) => call[1])).toEqual([{ event: "chosen_task" }]);
  firstActionWritten(user, "task");
  firstActionWritten(user, "task");
  expect(readFirstAction(user.id)?.createdOn).toBe("2026-09-27");
  expect(post).toHaveBeenCalledTimes(2);
  vi.setSystemTime(new Date("2026-09-28T12:00:00Z"));
  readFirstAction(user.id);
  expect(post).toHaveBeenCalledTimes(2);
  firstActionWritten(user, "task", false);
  expect(post).toHaveBeenLastCalledWith("/metrics/onboarding-action", { event: "meaningful_return" });
  expect(JSON.stringify(readFirstAction(user.id))).not.toContain("title");
});

test("opt-out and offline never transmit events; guidance remains available", () => {
  const disabled = { ...user, product_metrics_enabled: false };
  chooseFirstAction(disabled, "note");
  firstActionWritten(disabled, "note");
  actionMetric(disabled, "started");
  expect(post).not.toHaveBeenCalled();
  expect(readFirstAction(user.id)?.createdOn).toBeDefined();
  vi.stubGlobal("navigator", { onLine: false });
  actionMetric(user, "started");
  expect(post).not.toHaveBeenCalled();
  expect(readFirstAction("different-account")).toBeNull();
  clearFirstAction(user.id);
  expect(readFirstAction(user.id)).toBeNull();
});
