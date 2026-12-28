import type { SourceItem } from "@shared/types";

function stateOf(item: SourceItem): string {
  return typeof item.payload.state === "string" ? item.payload.state : "active";
}

function sectionOf(item: SourceItem): string {
  return typeof item.payload.section === "string" ? item.payload.section : "";
}

function isOpenTaskItem(item: SourceItem, sectionId: string | null, isDone: (itemId: string) => boolean): boolean {
  return (
    !item.hidden &&
    stateOf(item) === "active" &&
    (sectionId === null || sectionOf(item) === sectionId) &&
    !isDone(item.id)
  );
}

/** Picks an open task, from All or from a section, without writing or reordering any data. */
export function pickOpenTaskItem(
  items: SourceItem[],
  sectionId: string | null,
  isDone: (itemId: string) => boolean,
  random: () => number = Math.random,
  previousItemId?: string | null,
): SourceItem | null {
  const candidates = items.filter((item) => isOpenTaskItem(item, sectionId, isDone));
  if (candidates.length === 0) return null;
  // A single item can still come up again: there is no other honest choice.
  const withoutPrevious = previousItemId ? candidates.filter((item) => item.id !== previousItemId) : candidates;
  const pool = withoutPrevious.length > 0 ? withoutPrevious : candidates;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))] ?? null;
}

/** Finds the item again in the current data so the result does not survive a check or an archive. */
export function resolveOpenTaskItem(
  items: SourceItem[],
  itemId: string | null,
  sectionId: string | null,
  isDone: (itemId: string) => boolean,
): SourceItem | null {
  if (!itemId) return null;
  return items.find((item) => item.id === itemId && isOpenTaskItem(item, sectionId, isDone)) ?? null;
}

/** Compatibility with the section path that existed before the "All" choice. */
export const pickOpenSectionItem = (
  items: SourceItem[],
  sectionId: string,
  isDone: (itemId: string) => boolean,
  random: () => number = Math.random,
  previousItemId?: string | null,
) => pickOpenTaskItem(items, sectionId, isDone, random, previousItemId);

export const resolveOpenSectionItem = (
  items: SourceItem[],
  itemId: string | null,
  sectionId: string,
  isDone: (itemId: string) => boolean,
) => resolveOpenTaskItem(items, itemId, sectionId, isDone);
