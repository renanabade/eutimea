// Telas sob demanda: uma falha passageira de download se resolve sozinha; a persistente recarrega
// a página uma vez só, e um segundo recarregamento seguido nunca acontece (sem ciclo).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHUNK_RELOAD_TTL_MS, importWithRetry, isChunkLoadError, reloadOnce } from "../src/lib/lazyWithRetry";

const chunkError = () =>
  new TypeError("Failed to fetch dynamically imported module: https://eutimea.com/assets/OnboardingGate-abc.js");
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("reconhece erro de download de módulo e ignora os outros", () => {
  expect(isChunkLoadError(chunkError())).toBe(true);
  expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
  expect(isChunkLoadError(Object.assign(new Error("x"), { name: "ChunkLoadError" }))).toBe(true);
  expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
  expect(isChunkLoadError(null)).toBe(false);
});

it("sucesso depois de uma falha, sem recarregar", async () => {
  const module = { default: "Tela" };
  const importer = vi.fn().mockRejectedValueOnce(chunkError()).mockResolvedValueOnce(module);
  const reload = vi.fn();
  const result = importWithRetry(importer, { storage: memoryStorage(), reload });
  await vi.runAllTimersAsync();
  await expect(result).resolves.toBe(module);
  expect(importer).toHaveBeenCalledTimes(2);
  expect(reload).not.toHaveBeenCalled();
});

it("falha persistente recarrega uma vez e segura a tela enquanto recarrega", async () => {
  const importer = vi.fn().mockRejectedValue(chunkError());
  const reload = vi.fn();
  let settled = false;
  void importWithRetry(importer, { storage: memoryStorage(), reload, retries: 2 }).finally(() => {
    settled = true;
  });
  await vi.runAllTimersAsync();
  expect(importer).toHaveBeenCalledTimes(3);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(settled).toBe(false);
});

it("logo depois de um recarregamento automático, não recarrega de novo: o erro vai para a tela", async () => {
  const storage = memoryStorage();
  let clock = 1_000_000;
  const now = () => clock;
  const reload = vi.fn();
  const importer = vi.fn().mockRejectedValue(chunkError());
  const first = importWithRetry(importer, { storage, reload, now, retries: 0 });
  await vi.runAllTimersAsync();
  expect(reload).toHaveBeenCalledTimes(1);
  void first;
  // A página recarregou e o pedaço continua faltando.
  clock += 5_000;
  const second = importWithRetry(importer, { storage, reload, now, retries: 0 });
  await expect(second).rejects.toThrow("dynamically imported module");
  expect(reload).toHaveBeenCalledTimes(1);
  // Passado o prazo, uma nova falha (outro deploy) pode recarregar outra vez.
  clock += CHUNK_RELOAD_TTL_MS;
  expect(reloadOnce({ storage, reload, now })).toBe(true);
  expect(reload).toHaveBeenCalledTimes(2);
});

it("erro que não é de download sobe na hora, sem novas tentativas nem recarregar", async () => {
  const importer = vi.fn().mockRejectedValue(new Error("render bug"));
  const reload = vi.fn();
  await expect(importWithRetry(importer, { storage: memoryStorage(), reload })).rejects.toThrow("render bug");
  expect(importer).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
});

it("sem armazenamento não arrisca ciclo: não recarrega", () => {
  const reload = vi.fn();
  expect(reloadOnce({ storage: null, reload })).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});
