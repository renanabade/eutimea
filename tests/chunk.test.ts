// tests/chunk.test.ts — o fatiador puro que mantém o `IN (...)` abaixo do teto de ~100
// parâmetros do D1 (usado no caminho quente do completion). Prova: nenhum bloco passa de
// `size`, a reconstrução preserva a lista inteira e a ordem, e os casos de borda.

import { describe, it, expect } from "vitest";
import { chunk } from "@shared/chunk";

describe("chunk — fatiador de ids p/ o teto de parâmetros do D1", () => {
  it("150 ids em blocos de 90 → [90, 60], nenhum bloco estoura, reconstrói igual", () => {
    const ids = Array.from({ length: 150 }, (_, i) => `id-${i}`);
    const blocks = chunk(ids, 90);
    expect(blocks.length).toBe(2);
    expect(blocks.map((b) => b.length)).toEqual([90, 60]);
    expect(blocks.every((b) => b.length <= 90)).toBe(true);
    expect(blocks.flat()).toEqual(ids); // ordem e conteúdo intactos
  });

  it("múltiplo exato do tamanho não deixa bloco vazio", () => {
    const blocks = chunk(
      Array.from({ length: 180 }, (_, i) => i),
      90,
    );
    expect(blocks.map((b) => b.length)).toEqual([90, 90]);
  });

  it("lista menor que o tamanho vira um bloco só; lista vazia vira nenhum bloco", () => {
    expect(chunk([1, 2, 3], 90)).toEqual([[1, 2, 3]]);
    expect(chunk([], 90)).toEqual([]);
  });

  it("tamanho 1 fatia item a item", () => {
    expect(chunk(["a", "b", "c"], 1)).toEqual([["a"], ["b"], ["c"]]);
  });

  it("tamanho inválido (0, negativo, fracionário) lança — nunca gera bloco vazio silencioso", () => {
    expect(() => chunk([1], 0)).toThrow();
    expect(() => chunk([1], -3)).toThrow();
    expect(() => chunk([1], 1.5)).toThrow();
  });
});
