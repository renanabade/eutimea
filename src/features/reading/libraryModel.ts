import type { SourceWithItems } from "@/lib/sources";
import type { SourceItem } from "@shared/types";

export type ReadingBook = { item: SourceItem; source: SourceWithItems };
export const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
export function normalizeTags(values: string[]): string[] {
  const seen = new Set<string>();
  return values
    .map((v) => v.trim())
    .filter((v) => {
      const key = v.toLocaleLowerCase();
      if (!v || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
export function legacyShelves(source: SourceWithItems): { id: string; label: string }[] {
  return Array.isArray(source.config.shelves)
    ? source.config.shelves.filter(
        (v): v is { id: string; label: string } =>
          !!v && typeof v === "object" && typeof v.id === "string" && typeof v.label === "string",
      )
    : [];
}
export function bookTags({ item, source }: ReadingBook): string[] {
  return normalizeTags([
    ...strings(item.payload.reading_tags),
    ...legacyShelves(source)
      .filter((s) => strings(item.payload.shelves).includes(s.id))
      .map((s) => s.label),
  ]);
}
/** Only authorized, canonical source items enter the collection. Shelf references grant no access. */
export function collectReadingBooks(sources: SourceWithItems[]): ReadingBook[] {
  const seen = new Set<string>();
  return sources
    .filter((s) => s.type === "reading_list")
    .flatMap((source) =>
      source.items
        .filter((item) => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        })
        .map((item) => ({ item, source })),
    );
}
export function shelfContains(shelf: SourceWithItems, book: ReadingBook): boolean {
  if (strings(shelf.config.reading_excluded).includes(book.item.id)) return false;
  return book.source.id === shelf.id || strings(shelf.config.reading_refs).includes(book.item.id);
}
export function queueBooks(
  books: ReadingBook[],
  order: string[],
  states: Map<string, { status: string }>,
): ReadingBook[] {
  const byId = new Map(
    books
      .filter(
        (b) =>
          !b.item.hidden &&
          !["reading", "finished", "paused", "abandoned"].includes(states.get(b.item.id)?.status ?? ""),
      )
      .map((b) => [b.item.id, b]),
  );
  return [...new Set(order)].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}
export const isLibrary = (source: SourceWithItems) =>
  source.type === "reading_list" && source.config.reading_library === true;
export const availableShelves = (sources: SourceWithItems[]) =>
  sources.filter(
    (s) => s.type === "reading_list" && !isLibrary(s) && !s.archived_at && !s.config.reading_shelf_archived,
  );
