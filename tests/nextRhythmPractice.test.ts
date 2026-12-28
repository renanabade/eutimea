import { expect, test } from "vitest";
import type { Source, SourceItem } from "../shared/types";
import { isoDate } from "../shared/occurrence";
import { nextRhythmPractice } from "../src/features/source/nextRhythmPractice";

const source = { id: "rhythm", type: "rhythm", config: {}, hidden: false } as Source;
const item = (id: string, payload: Record<string, unknown>, extra: Partial<SourceItem> = {}) =>
  ({ id, source_id: source.id, title: id, kind: "slot", position: 0, hidden: false, payload, ...extra }) as SourceItem;

test("finds the next selected day across a year boundary, ignoring hidden habits and anchors", () => {
  const next = nextRhythmPractice(
    source,
    [
      item("hidden", { dow: [4] }, { hidden: true }),
      item("anchor", {}, { kind: "anchor" }),
      item("Read", { dow: [1, 5] }),
    ],
    new Date(2026, 11, 31),
  );
  expect(isoDate(next!.date)).toBe("2027-01-01");
  expect(next!.lines.map((line) => line.source_key)).toEqual(["rhythm|week-2026-12-28-dow-5|Read"]);
});

test("keeps today's unfinished practice, then finds next week's occurrence after completion", () => {
  const items = [item("Read", { dow: [0], time: "10:00" })];
  const today = new Date(2026, 8, 27);
  expect(isoDate(nextRhythmPractice(source, items, today)!.date)).toBe("2026-09-27");
  const next = nextRhythmPractice(source, items, today, new Set(["rhythm|week-2026-09-21-dow-0|Read"]));
  expect(isoDate(next!.date)).toBe("2026-10-04");
  expect(next!.lines[0]?.source_key).toBe("rhythm|week-2026-09-28-dow-0|Read");
  expect(isoDate(today)).toBe("2026-09-27");
});

test("uses the engine's legacy daily/weekday rules and ordering without inventing a schedule", () => {
  const next = nextRhythmPractice(
    source,
    [item("Anytime", {}), item("Morning", { dow: 0, moment: "manha" })],
    new Date(2026, 8, 27),
  );
  expect(next!.lines.map((line) => line.title)).toEqual(["Morning", "Anytime"]);
  expect(nextRhythmPractice(source, [], new Date(2026, 8, 27))).toBeNull();
  expect(
    nextRhythmPractice({ ...source, hidden: true }, [item("Hidden source", {})], new Date(2026, 8, 27)),
  ).toBeNull();
});
