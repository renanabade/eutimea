import "./SourceSection.css";
// Presentation only: domain operations remain in the shared hooks.
import { useTranslation } from "react-i18next";
import { useEffect, useState, useRef, type RefObject } from "react";
import type { SourceItem } from "@shared/types";
import styles from "./SourceItemControls.module.css";
import { PenGlyph } from "@/components/PenGlyph";

type Operation = () => void | Promise<unknown>;

function useReturnFocus(open: boolean, trigger: RefObject<HTMLButtonElement | null>) {
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open, trigger]);
}

export function DelInline({ onDelete, className = "src-item-del" }: { onDelete: Operation; className?: string }) {
  const { t } = useTranslation();
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const busy = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useReturnFocus(confirm, trigger);
  const remove = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(false);
    try {
      await onDelete();
      setConfirm(false);
    } catch {
      setError(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  if (confirm) {
    return (
      <span
        className={`src-del-confirm ${styles.confirm}`}
        aria-busy={pending}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy.current) {
            e.stopPropagation();
            setConfirm(false);
          }
        }}
      >
        <span className="src-del-confirm-q">{t("source.confirmDeleteItem")}</span>
        <button
          type="button"
          className={`src-del-confirm-yes ${styles.button}`}
          disabled={pending}
          onClick={() => void remove()}
        >
          {t(pending ? "common.loading" : "areas.delete")}
        </button>
        <button
          autoFocus
          type="button"
          className={`src-del-confirm-no ${styles.button}`}
          disabled={pending}
          onClick={() => setConfirm(false)}
        >
          {t("common.cancel")}
        </button>
        {error && (
          <span role="alert" className={styles.error}>
            {t("source.changeError")}
          </span>
        )}
      </span>
    );
  }
  return (
    <button
      ref={trigger}
      type="button"
      className={`${className} ${styles.icon}`}
      title={t("source.deleteItem")}
      aria-label={t("source.deleteItem")}
      onClick={(e) => {
        e.stopPropagation();
        setError(false);
        setConfirm(true);
      }}
    >
      ✕
    </button>
  );
}

export function EditableItem({
  item,
  done,
  color,
  by,
  onToggle,
  onRename,
  onDelete,
}: {
  item: SourceItem;
  done: boolean;
  color: string;
  by?: string | null;
  onToggle: () => void;
  onRename: (title: string) => void | Promise<unknown>;
  onDelete: Operation;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.title);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useReturnFocus(editing, trigger);
  const start = () => {
    setDraft(item.title);
    setError(false);
    setEditing(true);
  };
  const cancel = () => {
    if (busy.current) return;
    setDraft(item.title);
    setError(false);
    setEditing(false);
  };
  const commitRename = async () => {
    const title = draft.trim();
    if (!title || busy.current) return;
    if (title === item.title) {
      setEditing(false);
      return;
    }
    busy.current = true;
    setPending(true);
    setError(false);
    try {
      await onRename(title);
      setEditing(false);
    } catch {
      setError(true);
      input.current?.focus();
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <div className={`src-item ${styles.item}`} data-done={done ? "1" : "0"}>
      <input
        type="checkbox"
        className="src-item-check-input"
        checked={done}
        onChange={onToggle}
        aria-label={item.title}
      />
      <label className="src-item-check" style={{ color }} onClick={onToggle} aria-hidden="true">
        <span className="src-item-mark">✓</span>
      </label>
      {editing ? (
        <form
          className={styles.editor}
          aria-busy={pending}
          onSubmit={(e) => {
            e.preventDefault();
            void commitRename();
          }}
        >
          <input
            ref={input}
            autoFocus
            className={styles.input}
            aria-label={t("source.renameItem")}
            value={draft}
            readOnly={pending}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                cancel();
              }
            }}
          />
          <div className={styles.actions}>
            <button type="submit" className={styles.button} disabled={pending || !draft.trim()}>
              {t(pending ? "common.loading" : "common.save")}
            </button>
            <button type="button" className={styles.button} disabled={pending} onClick={cancel}>
              {t("common.cancel")}
            </button>
          </div>
          {error && (
            <span role="alert" className={styles.error}>
              {t("source.changeError")}
            </span>
          )}
        </form>
      ) : (
        <span className="src-item-title" onDoubleClick={start}>
          {item.title}
        </span>
      )}
      {by && !editing && <span className="eut-mark-by">{by}</span>}
      {!editing && (
        <>
          <button
            ref={trigger}
            type="button"
            className={`src-item-edit ${styles.icon}`}
            aria-label={t("source.renameItem")}
            title={t("source.renameItem")}
            onClick={start}
          >
            <PenGlyph size={16} />
          </button>
          <DelInline onDelete={onDelete} />
        </>
      )}
    </div>
  );
}

export function QuickAddInline({
  placeholder,
  onAdd,
  pending,
}: {
  placeholder: string;
  onAdd: (title: string) => void | Promise<unknown>;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(false);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useReturnFocus(open, trigger);
  const cancel = () => {
    if (busy.current || pending) return;
    setOpen(false);
    setValue("");
    setError(false);
  };
  const submit = async () => {
    const title = value.trim();
    if (!title || pending || busy.current) return;
    busy.current = true;
    setSubmitting(true);
    setError(false);
    try {
      await onAdd(title);
      setValue("");
      setOpen(false);
    } catch {
      setError(true);
      input.current?.focus();
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  };
  if (!open) {
    return (
      <button
        ref={trigger}
        type="button"
        className={`src-quickadd-trigger ${styles.trigger}`}
        onClick={() => {
          setError(false);
          setOpen(true);
        }}
      >
        + {placeholder}
      </button>
    );
  }
  return (
    <form
      className={`src-quickadd ${styles.quickAdd}`}
      aria-busy={pending || submitting}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        ref={input}
        autoFocus
        className={`src-quickadd-input ${styles.input}`}
        aria-label={placeholder}
        value={value}
        readOnly={pending || submitting}
        onChange={(e) => setValue(e.target.value)}
        placeholder={placeholder}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            cancel();
          }
        }}
      />
      <button type="submit" className={styles.button} disabled={!value.trim() || pending || submitting}>
        {t(pending || submitting ? "common.loading" : "common.add")}
      </button>
      <button type="button" className={styles.button} disabled={pending || submitting} onClick={cancel}>
        {t("common.cancel")}
      </button>
      {error && (
        <span role="alert" className={styles.error}>
          {t("source.changeError")}
        </span>
      )}
    </form>
  );
}

export function SectionHead({ label, cap }: { label: string; cap?: string }) {
  return (
    <div className="eut-sec-head">
      <span className="eut-sec-label" role="heading" aria-level={2}>
        {label}
      </span>
      <span className="eut-sec-rule" />
      {cap && <span className="eut-sec-cap">{cap}</span>}
    </div>
  );
}

export function SecDivider() {
  return (
    <div className="src-rhythm-page-divider" aria-hidden="true">
      <span className="src-rhythm-page-div-line" />
    </div>
  );
}
