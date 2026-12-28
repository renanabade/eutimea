import { describe, expect, it } from "vitest";
import {
  collectReadingBooks,
  bookTags,
  normalizeTags,
  shelfContains,
  queueBooks,
} from "../src/features/reading/libraryModel";
import type { SourceWithItems } from "../src/lib/sources";

const source = (id: string, config: Record<string, unknown> = {}, items: unknown[] = []) =>
  ({ id, type: "reading_list", config, items, category_ids: [] }) as unknown as SourceWithItems;
const item = (id: string, source_id: string, payload = {}) => ({
  id,
  source_id,
  title: id,
  payload,
  position: 0,
  hidden: false,
});

describe("reading workspace identity and organization", () => {
  it("keeps the canonical book once across shelf references, and never invents inaccessible books", () => {
    const origin = source("origin", {}, [item("book", "origin")]);
    const shelf = source("shelf", { reading_refs: ["book", "foreign-book"] });
    const books = collectReadingBooks([origin, shelf]);
    expect(books).toHaveLength(1);
    expect(books[0].source.id).toBe("origin");
    expect(shelfContains(shelf, books[0])).toBe(true);
    expect(collectReadingBooks([shelf])).toEqual([]);
  });
  it("keeps books and legacy category names when a shelf is archived", () => {
    const origin = source("origin", { reading_shelf_archived: true, shelves: [{ id: "a", label: "Filosofia" }] }, [
      item("book", "origin", { shelves: ["a"], reading_tags: ["Faculdade"] }),
    ]);
    const books = collectReadingBooks([origin]);
    expect(books).toHaveLength(1);
    expect(bookTags(books[0])).toEqual(["Faculdade", "Filosofia"]);
  });
  it("normalizes repeated categories while preserving the person's label", () => {
    expect(normalizeTags([" Literatura ", "literatura", "", "Leitura técnica"])).toEqual([
      "Literatura",
      "Leitura técnica",
    ]);
  });
  it("orders the personal queue without enrolling the entire unread collection", () => {
    const books = collectReadingBooks([
      source("origin", {}, [item("a", "origin"), item("b", "origin"), item("c", "origin")]),
    ]);
    expect(queueBooks(books, ["b", "a", "missing", "b"], new Map())).toEqual([books[1], books[0]]);
    expect(queueBooks(books, ["b", "a"], new Map([["b", { status: "reading" }]]))).toEqual([books[0]]);
  });
});
