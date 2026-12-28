import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { openActionDraft } from "./draft";

export function useActionDraft<T>(id: string, initial: () => T) {
  const { data: user } = useAuth();
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const [draft, setState] = useState(initial);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const store = useRef<Awaited<ReturnType<typeof openActionDraft<T>>> | null>(null);
  useEffect(() => {
    if (!user) return;
    let disposed = false;
    let opened: typeof store.current = null;
    setReady(false);
    setError(false);
    void openActionDraft<T>(user.id, id)
      .then(async (value) => {
        opened = value;
        const saved = await value.read();
        if (disposed) {
          value.close();
          return;
        }
        store.current = value;
        setState(saved ?? initialRef.current());
        setReady(true);
      })
      .catch(() => {
        opened?.close();
        if (!disposed) setError(true);
      });
    return () => {
      disposed = true;
      store.current = null;
      opened?.close();
    };
  }, [user?.id, id]);
  const setDraft = (value: T) => {
    setState(value);
    if (store.current)
      void store.current
        .save(value)
        .then(() => setError(false))
        .catch(() => setError(true));
  };
  const checkpoint = async () => {
    if (!store.current) throw new Error("draft_unavailable");
    await store.current.save(draft);
  };
  const reset = async ({ afterSave = false }: { afterSave?: boolean } = {}) => {
    const empty = initialRef.current();
    try {
      if (!store.current) throw new Error("draft_unavailable");
      // If deleting the row fails, a saved blank draft cannot resurrect an already saved activity.
      if (afterSave) await store.current.save(empty);
      await store.current.clear();
      setState(empty);
      setError(false);
    } catch (cause) {
      // The caller already has a domain receipt. Keep the composer clear even if storage failed.
      if (afterSave) setState(empty);
      setError(true);
      throw cause;
    }
  };
  return { draft, setDraft, ready, error, checkpoint, reset };
}
