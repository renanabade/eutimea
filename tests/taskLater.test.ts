// tests/taskLater.test.ts: "For later" removes the task from Today and from "Left behind" without changing the
// date.
import { describe, expect, it } from "vitest";
import { behindCandidates, getItemsForDate } from "../shared/engines";
import { groupByWhen } from "../src/features/tasks/when";
import type { Source, SourceItem } from "../shared/types";

const source = { id: "s", type: "tasks", config: {}, hidden: false } as unknown as Source;
const item = (id: string, payload: Record<string, unknown>) =>
  ({ id, source_id: "s", title: id, payload, position: 0, hidden: false }) as unknown as SourceItem;
const day = new Date(2026, 10, 4);

describe("for later", () => {
  it("leaves Today and Left behind; pinned to Today comes back", () => {
    const items = [
      item("a", {}),
      item("b", { later: true }),
      item("c", { later: true, date: "2026-11-01" }),
      item("d", { later: true, today: true }),
    ];
    expect(getItemsForDate(source, items, day).map((line) => line.item_id)).toEqual(["a", "d"]);
    expect(behindCandidates(source, items, day)).toEqual([]);
    expect(items[2]!.payload.date).toBe("2026-11-01");
  });

  it("lands in the last group of the by-date lens", () => {
    const groups = groupByWhen(
      [
        { position: 0, date: "2026-11-04" },
        { position: 1, date: "", later: true },
        { position: 2, date: "" },
      ],
      "2026-11-04",
    );
    expect(groups.map((group) => group.key)).toEqual(["due", "someday", "later"]);
  });

  it("a due date that arrived brings the task to Today, even with a future date or for later", () => {
    const items = [
      item("cedo", { date: "2026-11-20", deadline: "2026-11-04" }),
      item("depois", { later: true, deadline: "2026-11-03" }),
      item("longe", { date: "2026-11-20", deadline: "2026-11-30" }),
      item("lixo", { date: "2026-11-20", deadline: "amanhã" }),
    ];
    expect(
      getItemsForDate(source, items, day)
        .map((line) => line.item_id)
        .sort(),
    ).toEqual(["cedo", "depois"]);
  });
});
