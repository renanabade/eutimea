import { GLOBAL_SCENARIO_TYPES, type Category } from "@shared/types";
import type { SourceWithItems } from "@/lib/sources";
import { isRetiredSource } from "@shared/retiredTools";

export function indexAreaSources(sources: SourceWithItems[], active: string | null, showHidden: boolean) {
  const scoped = sources
    .filter((source) => !["picker", "calendar", "tasks"].includes(source.type) && !isRetiredSource(source))
    .filter(
      (source) =>
        source.shared_role === "member" ||
        GLOBAL_SCENARIO_TYPES.includes(source.type) ||
        (source.scenario_id ?? null) === active,
    )
    .slice()
    .sort((a, b) => a.position - b.position);
  const owned = scoped.filter((source) => source.shared_role !== "member");
  const visible = owned.filter(
    (source) =>
      !source.config.reading_library &&
      !source.config.reading_shelf_archived &&
      !source.archived_at &&
      (!source.hidden || showHidden),
  );
  const byArea = new Map<string, SourceWithItems[]>();
  for (const source of visible)
    for (const id of source.category_ids) byArea.set(id, [...(byArea.get(id) ?? []), source]);
  return {
    byArea,
    loose: visible.filter((source) => !source.category_ids.length && source.type !== "rhythm"),
    shared: scoped.filter(
      (source) => source.shared_role === "member" && !source.archived_at && (!source.hidden || showHidden),
    ),
    archived: owned.filter((source) => !!source.archived_at),
    hiddenCount: owned.filter((source) => source.hidden && !source.archived_at).length,
  };
}

export function categoryPath(categories: Category[], id: string): string {
  const path: string[] = [],
    seen = new Set<string>();
  let current = categories.find((category) => category.id === id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current.name);
    current = current.parent_id ? categories.find((category) => category.id === current!.parent_id) : undefined;
  }
  return path.join(" / ");
}

export function areaParentOptions(categories: Category[], id?: string): Category[] {
  return categories.filter((candidate) => {
    const seen = new Set<string>();
    let current: Category | undefined = candidate;
    while (current && !seen.has(current.id)) {
      if (current.id === id) return false;
      seen.add(current.id);
      current = current.parent_id ? categories.find((category) => category.id === current!.parent_id) : undefined;
    }
    return true;
  });
}
