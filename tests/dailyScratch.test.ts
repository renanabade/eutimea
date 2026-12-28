import { describe, expect, it } from "vitest";
import { getItemsForDate } from "../shared/engines";
import type { Source, SourceItem } from "../shared/types";

const source = { id: "s1", type: "list", hidden: false, config: { daily_scratch: true } } as unknown as Source;
const item = (id: string, payload: Record<string, unknown>) =>
  ({ id, source_id: "s1", title: id, payload, position: 0, hidden: false }) as unknown as SourceItem;

describe("item avulso do dia", () => {
  it("aparece só no dia em que entrou; item sem dia continua todo dia", () => {
    const items = [item("avulso", { day: "2026-10-12" }), item("fixo", {})];
    expect(getItemsForDate(source, items, new Date(2026, 9, 12, 23, 59)).map((l) => l.item_id)).toEqual([
      "avulso",
      "fixo",
    ]);
    expect(getItemsForDate(source, items, new Date(2026, 9, 13, 0, 0)).map((l) => l.item_id)).toEqual(["fixo"]);
  });
});
