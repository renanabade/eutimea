// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourceWithItems } from "../src/lib/sources";

const mocks = vi.hoisted(() => ({ update: vi.fn().mockResolvedValue(undefined), toggle: vi.fn(), setFlag: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "pt" } }) }));
vi.mock("../src/lib/completion", () => ({
  useToggleCompletion: () => ({ mutate: mocks.toggle }),
  useItemFlags: () => ({ data: new Map() }),
  useSetFlag: () => ({ mutate: mocks.setFlag }),
}));
vi.mock("../src/lib/sources", () => ({ useUpdateItem: () => ({ mutate: mocks.update, mutateAsync: mocks.update }) }));
vi.mock("../src/lib/useLearned", () => ({ useLearned: () => ({ teaching: false, learned: false }) }));
vi.mock("../src/lib/auth", () => ({ useAuth: () => ({ data: null }) }));
import { WorkoutSession } from "../src/features/workout/WorkoutSession";

let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
  mocks.update.mockClear();
  mocks.toggle.mockClear();
  mocks.setFlag.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(WorkoutSession, {
        source: { id: "workout-test", config: {} } as SourceWithItems,
        item: { id: "session-a", title: "A", payload: {} },
        occ: "2026-10-03",
        doneKeys: new Set<string>(),
        entries: [
          { id: "squat", order: 0, name: "Agachamento", sets: 3, repMin: 8, repMax: 12, load: 12.5, restSec: 90 },
        ],
      }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("preserves fractional prescribed loads when saving an exercise", async () => {
  await act(async () => (host.querySelector(".wkt-ex-editbtn") as HTMLButtonElement).click());
  await act(async () =>
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(mocks.update.mock.calls[0][0].payload.entries[0].load).toBe(12.5);
});

it("expires rest after wall-clock time passes while the tab is suspended", async () => {
  await act(async () => (host.querySelector(".wkt-rest") as HTMLButtonElement).click());
  expect(host.querySelector(".wkt-resttimer-t")?.textContent).toBe("1:30");
  vi.setSystemTime(new Date("2026-10-03T12:02:00Z"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(host.querySelector(".wkt-resttimer")).toBeNull();
});

it("finishes with the session completion key and stops active rest", async () => {
  await act(async () => (host.querySelector(".wkt-rest") as HTMLButtonElement).click());
  await act(async () => (host.querySelector(".wkt-conclude") as HTMLButtonElement).click());
  expect(mocks.toggle).toHaveBeenCalledWith({ source_key: "workout-test|2026-10-03|session-a", done: true });
  expect(host.querySelector(".wkt-resttimer")).toBeNull();
});

it("does not overwrite entered values with suggestions when marking before flags refresh", async () => {
  const row = host.querySelector(".wkt-setrow")!;
  const [load, reps] = row.querySelectorAll<HTMLInputElement>("input");
  await act(async () => {
    load!.value = "27,5";
    load!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    reps!.value = "10";
    reps!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    (row.querySelector(".wkt-set-check") as HTMLButtonElement).click();
  });
  // Flags remain empty: neither blur has reached the canonical query yet.
  expect(mocks.setFlag.mock.calls.map(([write]) => write)).toEqual([
    { source_key: "workout-test|2026-10-03|session-a:squat:s0", flag: "load", value: "27,5" },
    { source_key: "workout-test|2026-10-03|session-a:squat:s0", flag: "reps", value: "10" },
  ]);
  expect(mocks.toggle).toHaveBeenCalledWith({ source_key: "workout-test|2026-10-03|session-a:squat:s0", done: true });
});

it("still accepts suggestions for an untouched empty set", async () => {
  await act(async () => (host.querySelector(".wkt-set-check") as HTMLButtonElement).click());
  expect(mocks.setFlag.mock.calls.map(([write]) => [write.flag, write.value])).toEqual([
    ["load", "12.5"],
    ["reps", "12"],
  ]);
});
