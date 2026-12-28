// @vitest-environment happy-dom
// The flame screen: opens with the week read from the server (no "0" or "did not count" from stale cache) and
// closes immediately when the person unchecks, without ever passing through "0-day streak".
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountStreakResponse } from "../src/lib/completion";

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    data: undefined as unknown,
    next: undefined as unknown,
    refetch: vi.fn(async () => {
      if (state.next) {
        state.data = state.next;
        state.next = undefined;
        state.emit();
      }
      return { data: state.data };
    }),
    emit() {
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return state;
});

vi.mock("@/lib/completion", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useAccountStreak: () => {
      const data = useSyncExternalStore(store.subscribe, () => store.data);
      return { data, isError: false, refetch: store.refetch };
    },
  };
});
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => createElement("a", null, children as never),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en" },
    t: (key: string, options?: Record<string, unknown>) => {
      if (key === "streakCheer.title") return `${options?.count}-day streak!`;
      if (key === "today.account.state.missed") return "Didn't count";
      if (key === "today.account.state.rest") return "Rest";
      return options ? `${key} ${JSON.stringify(options)}` : key;
    },
  }),
}));

import { AccountStreak } from "../src/features/today/AccountStreak";

const TODAY = "2026-12-10";
const days = ["2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", TODAY];
function streak(
  over: Partial<AccountStreakResponse>,
  past: AccountStreakResponse["week"][number]["state"] = "rest",
): AccountStreakResponse {
  const credited = over.today_credited ?? false;
  return {
    current: 0,
    best: 0,
    today: TODAY,
    today_credited: false,
    week: days.map((date) => ({ date, state: date === TODAY ? (credited ? "credited" : "open") : past })),
    progress_hidden: false,
    celebrations_hidden: false,
    yesterday: past,
    freezes: { available: 2, cap: 2 },
    recovery: null,
    today_counts: {},
    complete_days: 0,
    level: { level: 1, xp: 0, into: 0, span: 100, up_today: false },
    card: { days: 0, target: 5, complete: false },
    week_xp: 0,
    nudged_by: [],
    milestones: { achieved: [], today: null, next: 7 },
    reward: { cards_to_next: 4, cooldown_until: null, premium_until: null, granted_today: null, is_premium: false },
    missions: [],
    ...over,
  };
}

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduce"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  store.data = undefined;
  store.next = undefined;
  store.refetch.mockClear();
});

const dialog = () => document.body.querySelector("[role=dialog]");
async function set(data: AccountStreakResponse) {
  await act(async () => {
    store.data = data;
    store.emit();
  });
}
async function markFirstHabit(cached: AccountStreakResponse, server: AccountStreakResponse) {
  await set(streak({}));
  act(() => root.render(createElement(AccountStreak)));
  store.next = server;
  await set(cached);
  await act(async () => {
    vi.advanceTimersByTime(700);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

it("opens on the first day with 1 and rest days, even with the old cache saying 'did not count'", async () => {
  // The optimistic cache was from before the first practice: the earlier days came as missed.
  const cached = streak({ current: 1, best: 1, today_credited: true }, "missed");
  const server = streak({ current: 1, best: 1, today_credited: true }, "rest");
  await markFirstHabit(cached, server);
  expect(store.refetch).toHaveBeenCalled();
  const panel = dialog();
  expect(panel).not.toBeNull();
  expect(panel!.querySelector("b")!.textContent).toBe("1");
  expect(panel!.textContent).toContain("1-day streak!");
  expect(panel!.textContent).not.toContain("Didn't count");
  expect(panel!.textContent).toContain("Rest");
});

it("unchecking with the screen open closes it immediately and never shows a 0-day streak", async () => {
  const credited = streak({ current: 1, best: 1, today_credited: true });
  await markFirstHabit(credited, credited);
  expect(dialog()).not.toBeNull();
  await set(streak({ current: 0, best: 1, today_credited: false }));
  expect(dialog()).toBeNull();
  expect(document.body.textContent).not.toContain("0-day streak");
});
