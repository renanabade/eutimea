// tests/chunk.test.ts: the pure slicer that keeps `IN (...)` below D1's ~100 parameter ceiling (used in the hot
// completion path). Proves: no block exceeds `size`, reconstruction preserves the whole list and order, and the
// edge cases.

import { describe, it, expect } from "vitest";
import { chunk } from "@shared/chunk";

describe("chunk: id slicer for D1's parameter ceiling", () => {
  it("150 ids in blocks of 90 → [90, 60], no block overflows, rebuilds the same", () => {
    const ids = Array.from({ length: 150 }, (_, i) => `id-${i}`);
    const blocks = chunk(ids, 90);
    expect(blocks.length).toBe(2);
    expect(blocks.map((b) => b.length)).toEqual([90, 60]);
    expect(blocks.every((b) => b.length <= 90)).toBe(true);
    expect(blocks.flat()).toEqual(ids); // order and content intact
  });

  it("an exact multiple of the size leaves no empty block", () => {
    const blocks = chunk(
      Array.from({ length: 180 }, (_, i) => i),
      90,
    );
    expect(blocks.map((b) => b.length)).toEqual([90, 90]);
  });

  it("a list smaller than the size becomes a single block; an empty list becomes no block", () => {
    expect(chunk([1, 2, 3], 90)).toEqual([[1, 2, 3]]);
    expect(chunk([], 90)).toEqual([]);
  });

  it("tamanho 1 fatia item a item", () => {
    expect(chunk(["a", "b", "c"], 1)).toEqual([["a"], ["b"], ["c"]]);
  });

  it("an invalid size (0, negative, fractional) throws: never a silent empty block", () => {
    expect(() => chunk([1], 0)).toThrow();
    expect(() => chunk([1], -3)).toThrow();
    expect(() => chunk([1], 1.5)).toThrow();
  });
});
