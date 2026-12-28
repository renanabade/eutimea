// "And the next" queue on the Tasks board.
//
// Enter accepts the title and already opens the next field. The previous write may still be in flight: the local
// write is asynchronous, and on the HTTP path the client still pulls the replica. Meanwhile, a second Enter was
// ignored. No error. When the write finished, the draft was cleared and took along what had been typed over it.
// Five quick Enters left two tasks.

import { useRef, useSyncExternalStore } from "react";

export interface RapidCreateSnapshot<T> {
  /** Already accepted, not yet sent. The one being written now is not included here. */
  pending: readonly T[];
  /** The write that failed. The following ones stay in `pending` until the retry. */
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

/** One queue per board. `save` may change on each render; the queue does not. */
export function useRapidCreate<T>(save: (body: T) => Promise<void>) {
  const saveRef = useRef(save);
  saveRef.current = save;
  const queueRef = useRef<RapidCreateQueue<T> | null>(null);
  if (!queueRef.current) queueRef.current = createRapidCreate((body) => saveRef.current(body));
  const queue = queueRef.current;
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  return { push: queue.push, retry: queue.retry, pending: snapshot.pending, failed: snapshot.failed };
}
