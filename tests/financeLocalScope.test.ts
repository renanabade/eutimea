// Prévia gratuita do Financeiro (#90 A7): a réplica offline acompanha a janela que o servidor entrega.
// Quando o plano ou o mês da prévia mudam, o cursor antigo não cobre o que entrou ou saiu da janela;
// a réplica é refeita por snapshot, sem perder a fila.
import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { openFinanceLocal } from "../src/features/finance/local/store";
import type { FinanceSyncTransport } from "../src/features/finance/local/transport";

if (!(globalThis.navigator as { locks?: unknown }).locks) {
  const tails = new Map<string, Promise<unknown>>();
  Object.defineProperty(globalThis.navigator, "locks", {
    configurable: true,
    value: {
      request: <T>(name: string, fn: () => Promise<T>) => {
        const run = (tails.get(name) ?? Promise.resolve()).then(fn, fn);
        tails.set(
          name,
          run.catch(() => undefined),
        );
        return run;
      },
    },
  });
}

it("refaz a réplica por snapshot quando o escopo muda, e só então", async () => {
  const userId = crypto.randomUUID();
  let scope: string | undefined = "month:2026-11";
  const calls = { pull: 0, snapshot: 0 };
  const transport: FinanceSyncTransport = {
    authenticate: async () => userId,
    initialize: async () => {},
    pull: async () => {
      calls.pull++;
      return { documents: [], after: 5, until: 5, has_more: false, caught_up: true, scope };
    },
    push: async () => {
      throw new Error("no push expected");
    },
    snapshot: async () => {
      calls.snapshot++;
      return { documents: [], after: 5, until: 5, has_more: false, revision: 0, receipts: [], scope };
    },
  };
  const store = await openFinanceLocal({ userId, deviceId: crypto.randomUUID(), transport });
  try {
    // Réplica nova ("full" por omissão) recebendo a prévia: snapshot da janela do mês.
    await store.sync();
    expect(calls.snapshot).toBe(1);
    expect(await store.status()).toMatchObject({ ready: true, scope: "month:2026-11" });
    // Mesmo escopo: só o pull incremental.
    await store.sync();
    expect(calls.snapshot).toBe(1);
    // Virada do mês da prévia e, depois, a assinatura: cada mudança refaz a réplica uma vez.
    scope = "month:2026-12";
    await store.sync();
    expect(calls.snapshot).toBe(2);
    expect(await store.status()).toMatchObject({ scope: "month:2026-12" });
    scope = undefined;
    await store.sync(); // servidor antigo/Premium sem o campo = "full"
    expect(calls.snapshot).toBe(3);
    expect(await store.status()).toMatchObject({ scope: "full" });
    await store.sync();
    expect(calls.snapshot).toBe(3);
  } finally {
    await store.close();
  }
});
