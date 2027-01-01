// NoteSource: source presentation; operations stay in the shared hooks.
import { holdNotePull } from "@/lib/freshData";
import type { SourceWithItems } from "@/lib/sources";
import { useTranslation } from "react-i18next";
import { useAddItem, useUpdateItem } from "@/lib/sources";
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { useSaveOnExit, type ModoDeSaida } from "@/lib/saveOnExit";
import { useNoteConnection } from "@/lib/notes";
import styles from "./dailySources.module.css";

type SaveStatus = "idle" | "unsaved" | "saved" | "local" | "saving" | "error";

export function NoteSource({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id);
  const updateItem = useUpdateItem(source.id);
  const { runtime: noteRuntime, state: noteState } = useNoteConnection();

  const note = source.items[0] ?? null;
  const [text, setText] = useState<string>(() => (note?.payload?.body as string | undefined) ?? note?.title ?? "");
  const [status, setStatus] = useState<SaveStatus>("idle");
  const noteIdRef = useRef<string | null>(note?.id ?? null);
  const draft = useRef({ text, revision: 0, acknowledged: 0 });
  const creation = useRef<null | {
    requestId: string;
    localId?: string;
    text: string;
    title: string;
    revision: number;
  }>(null);
  const running = useRef<Promise<void> | null>(null);
  const timer = useRef<number | null>(null);
  const mounted = useRef(true);
  // After the 1st seed, a delayed HTTP response with an old body must not erase what the local replica (or the
  // already confirmed typing itself) already showed.
  const seededLen = useRef(text.length);
  const show = (value: SaveStatus) => {
    if (mounted.current) setStatus(value);
  };
  const clearTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  // Bootstrap may mount an empty source or an older HTTP body before local hydration.
  // Adopt the initial/same item only before any keystroke, creation or write. A later
  // receipt must never replace this editor's draft or change its established identity.
  useLayoutEffect(() => {
    if (!note || creation.current || running.current || draft.current.revision !== 0) return;
    if (noteIdRef.current && noteIdRef.current !== note.id) return;
    const body = (note.payload?.body as string | undefined) ?? note.title ?? "";
    // HTTP×replica race: the old (shorter) remote response arrived after local hydration and rewrote the textarea:
    // ~1,500 characters vanished on reload.
    if (noteIdRef.current === note.id && body.length < seededLen.current) return;
    noteIdRef.current = note.id;
    draft.current = { ...draft.current, text: body };
    seededLen.current = Math.max(seededLen.current, body.length);
    setText(body);
  }, [note]);

  const deriveTitle = (body: string) => {
    const first =
      body
        .split("\n")
        .map((s) => s.trim())
        .find(Boolean) ?? "";
    return first.slice(0, 80) || t("source.note.untitled");
  };

  /**
   * After a local receipt, only marks "saved" when the queue went to the server. `pending` = do not acknowledge the
   * revision yet (beforeunload keeps protecting).
   */
  const confirmServer = async (localReceipt: boolean): Promise<"saved" | "local" | "pending"> => {
    if (!localReceipt) return "saved";
    if (!noteRuntime || typeof noteRuntime.synchronize !== "function") return "local";
    show("local");
    await noteRuntime.synchronize();
    const snap = noteRuntime.snapshot();
    if (snap.error) throw new Error(snap.error);
    if (snap.pending > 0) return "pending";
    return "saved";
  };

  // One in-flight write owns creation and drains newer drafts in order. A retry of an
  // uncertain create keeps both its original body and identity; the returned item is
  // then updated to the latest draft. No historical duplicates are reconciled here.
  const exitModo = useRef<ModoDeSaida | undefined>(undefined);
  const persist = (modo?: ModoDeSaida): Promise<void> => {
    clearTimer();
    if (modo === "unload") exitModo.current = "unload";
    else if (modo === "background" && exitModo.current !== "unload") exitModo.current = "background";
    if (running.current) {
      // Exit in the middle of a flush: when it ends, resend what is left with remote/keepalive.
      if (exitModo.current) {
        return running.current
          .catch(() => {})
          .then(() => {
            if (draft.current.revision !== draft.current.acknowledged) return persist(exitModo.current);
          });
      }
      return running.current;
    }
    if (draft.current.revision === draft.current.acknowledged) {
      exitModo.current = undefined;
      return Promise.resolve();
    }
    show("saving");
    const save = async () => {
      try {
        while (draft.current.revision !== draft.current.acknowledged) {
          const current = { ...draft.current };
          // Reads on every iteration: an exit mid-flush still forces remote/keepalive on the next send. background
          // = normal fetch (page alive); unload = keepalive (~64KB) for F5/tab.
          const forceRemote = !!exitModo.current;
          const keepalive = exitModo.current === "unload";
          let receipt;
          if (noteIdRef.current) {
            receipt = await updateItem.mutateAsync({
              itemId: noteIdRef.current,
              title: deriveTitle(current.text),
              payload: { body: current.text },
              keepalive,
              remote: forceRemote,
            });
            if (receipt.item.payload.body !== current.text) throw new Error("note_revision_unconfirmed");
            const where = await confirmServer(!!receipt.local);
            if (where === "pending") {
              show("local");
              // Tries again shortly until the queue empties, without marking as acknowledged.
              clearTimer();
              timer.current = window.setTimeout(() => void persist(), 1200);
              return;
            }
            draft.current.acknowledged = current.revision;
            seededLen.current = Math.max(seededLen.current, current.text.length);
            show(
              draft.current.revision === draft.current.acknowledged
                ? where === "local"
                  ? "local"
                  : "saved"
                : "saving",
            );
            continue;
          } else {
            if (!creation.current && !current.text.trim()) {
              draft.current.acknowledged = current.revision;
              show("saved");
              return;
            }
            if (!creation.current) {
              const requestId = crypto.randomUUID();
              creation.current = {
                requestId,
                localId: !forceRemote && noteRuntime && noteState.ready ? requestId : undefined,
                text: current.text,
                title: deriveTitle(current.text),
                revision: current.revision,
              };
            }
            const first = creation.current;
            receipt = await addItem.mutateAsync({
              request_id: first.requestId,
              noteLocalId: first.localId,
              title: first.title,
              kind: "note",
              payload: { body: first.text },
              keepalive,
            });
            noteIdRef.current = receipt.item.id;
            // The idempotent HTTP replay returns the first body, never the retry body.
            if (receipt.item.payload.body === first.text) {
              const where = await confirmServer(!!receipt.local);
              if (where === "pending") {
                show("local");
                clearTimer();
                timer.current = window.setTimeout(() => void persist(), 1200);
                return;
              }
              draft.current.acknowledged = first.revision;
              seededLen.current = Math.max(seededLen.current, first.text.length);
              show(
                draft.current.revision === draft.current.acknowledged
                  ? where === "local"
                    ? "local"
                    : "saved"
                  : "saving",
              );
            }
          }
        }
      } catch {
        clearTimer();
        show("error");
      }
    };
    running.current = save().finally(() => {
      running.current = null;
      if (draft.current.revision === draft.current.acknowledged) exitModo.current = undefined;
    });
    return running.current;
  };
  // From the first keystroke, this editor owns the text until it closes (see holdNotePull).
  const releasePull = useRef<null | (() => void)>(null);
  useEffect(
    () => () => {
      releasePull.current?.();
      releasePull.current = null;
    },
    [],
  );
  const onChange = (value: string) => {
    releasePull.current ??= holdNotePull();
    draft.current = { ...draft.current, text: value, revision: draft.current.revision + 1 };
    setText(value);
    show("unsaved");
    clearTimer();
    timer.current = window.setTimeout(() => void persist(), 700);
  };
  const onBlur = () => {
    void persist();
  };

  // All exits share the queue and creation identity. HTTP writes use keepalive, but
  // neither async local writes nor a successor awaiting a receipt are guaranteed to
  // finish after document destruction. Warn until the latest draft is acknowledged.
  useSaveOnExit(
    (modo) => {
      void persist(modo);
    },
    () => draft.current.revision !== draft.current.acknowledged,
  );
  const persistRef = useRef(persist);
  persistRef.current = persist;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void persistRef.current();
    };
  }, []);

  const statusLabel =
    status === "unsaved"
      ? t("source.note.unsaved")
      : status === "local"
        ? t("source.note.savedLocal")
        : status === "saved"
          ? t("source.note.saved")
          : status === "saving"
            ? t("source.note.saving")
            : "";

  return (
    <div className={`src-write ${styles.note}`} data-save={status}>
      <textarea
        className="src-write-area"
        aria-label={source.title}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={t("source.note.placeholder")}
        spellCheck
      />
      <div className="src-write-status" aria-live="polite" data-state={status}>
        {status === "error" ? (
          <>
            {t("source.note.saveError")}{" "}
            <button type="button" className="btn btn-ghost" onClick={() => void persist()}>
              {t("common.retry")}
            </button>
          </>
        ) : (
          statusLabel
        )}
      </div>
    </div>
  );
}
