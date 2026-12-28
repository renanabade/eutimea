import { describe, expect, it } from "vitest";
import type { Category } from "../shared/types";
import type { SourceWithItems } from "../src/lib/sources";
import { areaParentOptions, categoryPath, indexAreaSources } from "../src/features/areas/areasModel";

const source = (id: string, extra: Partial<SourceWithItems> = {}): SourceWithItems => ({
  id,
  user_id: "owner",
  type: "list",
  title: id,
  icon: null,
  color: null,
  config: {},
  position: 0,
  hidden: false,
  scenario_id: null,
  category_ids: [],
  items: [],
  ...extra,
});
const area = (id: string, parent_id: string | null = null): Category => ({
  id,
  user_id: "owner",
  name: id,
  parent_id,
  color: null,
  icon: null,
  hidden: false,
  position: 0,
});

describe("the same source index for the Areas hub and area detail", () => {
  it("respects the active routine, global tools and sharing without duplicating the rhythm door, and leaves retired tools out", () => {
    const index = indexAreaSources(
      [
        source("base"),
        source("alternative", { scenario_id: "other", category_ids: ["home"] }),
        source("note", { type: "note", category_ids: ["home"] }),
        source("shared", { scenario_id: "different", shared_role: "member" }),
        source("rhythm-door", { type: "rhythm", scenario_id: "other" }),
        source("rhythm-in-area", { type: "rhythm", scenario_id: "other", category_ids: ["home"] }),
        source("tasks", { type: "tasks" }),
      ],
      "other",
      false,
    );
    expect(index.loose).toEqual([]);
    // The note came back on 2026-11-11 as a card: it appears in the Area it is in.
    expect(index.byArea.get("home")?.map((s) => s.id)).toEqual(["alternative", "note", "rhythm-in-area"]);
    expect(index.shared.map((s) => s.id)).toEqual(["shared"]);
  });
  it("keeps hidden sources recoverable and archived sources separate in any area", () => {
    const sources = [
      source("visible", { category_ids: ["child"] }),
      source("hidden", { hidden: true, category_ids: ["child"] }),
      source("archive", { archived_at: "2026-10-01", category_ids: ["child"] }),
    ];
    const index = indexAreaSources(sources, null, false);
    expect(index.byArea.get("child")?.map((s) => s.id)).toEqual(["visible"]);
    expect(index.hiddenCount).toBe(1);
    expect(index.archived.map((s) => s.id)).toEqual(["archive"]);
    expect(
      indexAreaSources(sources, null, true)
        .byArea.get("child")
        ?.map((s) => s.id),
    ).toEqual(["visible", "hidden"]);
  });
  it("keeps a source in every linked area, preserving membership and source identity", () => {
    const sharedMembership = source("multi", { category_ids: ["a", "b"] });
    const index = indexAreaSources([sharedMembership], null, false);
    expect(index.byArea.get("a")?.[0]).toBe(sharedMembership);
    expect(index.byArea.get("b")?.[0]).toBe(sharedMembership);
    expect(sharedMembership.category_ids).toEqual(["a", "b"]);
  });
});
it("does not offer self or descendants as a parent and labels nested areas unambiguously", () => {
  const categories = [area("root"), area("child", "root"), area("grandchild", "child"), area("other")];
  expect(areaParentOptions(categories, "root").map((c) => c.id)).toEqual(["other"]);
  expect(categoryPath(categories, "grandchild")).toBe("root / child / grandchild");
});
it("terminates even when an imported category path already contains a cycle", () => {
  const categories = [area("a", "b"), area("b", "a")];
  expect(categoryPath(categories, "a")).toBe("b / a");
  expect(areaParentOptions(categories, "a")).toEqual([]);
});
