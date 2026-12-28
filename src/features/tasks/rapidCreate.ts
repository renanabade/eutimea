// Fila de "e a próxima" no quadro de Tarefas.
//
// O Enter aceita o título e já abre o campo seguinte. A gravação anterior pode ainda estar
// no ar: a escrita local é assíncrona, e no caminho HTTP o cliente ainda puxa a réplica.
// Enquanto isso, um segundo Enter era ignorado. Sem erro. Quando a gravação terminava, o
// rascunho zerava e levava junto o que já tinha sido digitado por cima. Cinco Enter rápidos
// deixavam duas tarefas.

import { useRef, useSyncExternalStore } from "react";

export interface RapidCreateSnapshot<T> {
  /** Já aceitas, ainda não enviadas. A que está gravando agora não entra aqui. */
  pending: readonly T[];
  /** A gravação que falhou. As seguintes ficam em `pending` até o retry. */
  failed: T | null;
}

export interface RapidCreateQueue<T> {
  push: (body: T) => void;
  retry: () => void;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => RapidCreateSnapshot<T>;
}

const EMPTY = { pending: [], failed: null };

export function createRapidCreate<T>(save: (body: T) => Promise<void>): RapidCreateQueue<T> {
  let queue: T[] = [];
  let active: T | null = null;
  let failed: T | null = null;
  let pumping = false;
  let snapshot: RapidCreateSnapshot<T> = EMPTY;
  const listeners = new Set<() => void>();

  function publish() {
    const pending = active !== null && queue[0] === active ? queue.slice(1) : queue.slice();
    snapshot = { pending, failed };
    for (const listener of listeners) listener();
  }

  async function pump() {
    if (pumping || failed) return;
    pumping = true;
    try {
      while (queue.length > 0 && !failed) {
        const job = queue[0]!;
        active = job;
        publish();
        try {
          await save(job);
          if (queue[0] === job) queue.shift();
          active = null;
          publish();
        } catch {
          if (queue[0] === job) queue.shift();
          active = null;
          failed = job;
          publish();
          break;
        }
      }
    } finally {
      pumping = false;
    }
    if (queue.length > 0 && !failed) void pump();
  }

  return {
    push(body) {
      queue.push(body);
      publish();
      void pump();
    },
    retry() {
      if (!failed || pumping) return;
      queue.unshift(failed);
      failed = null;
      publish();
      void pump();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
  };
}

/** Uma fila por quadro. `save` pode mudar a cada render; a fila não. */
export function useRapidCreate<T>(save: (body: T) => Promise<void>) {
  const saveRef = useRef(save);
  saveRef.current = save;
  const queueRef = useRef<RapidCreateQueue<T> | null>(null);
  if (!queueRef.current) queueRef.current = createRapidCreate((body) => saveRef.current(body));
  const queue = queueRef.current;
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  return { push: queue.push, retry: queue.retry, pending: snapshot.pending, failed: snapshot.failed };
}
