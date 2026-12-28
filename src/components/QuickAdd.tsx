import "./QuickAdd.css";
// src/components/QuickAdd.tsx — "+ adicionar" leve do modelo híbrido (ARCHITECTURE §6).
// Append-only: só captura um título e dispara onAdd. Sem horário, sem formulário pesado.
// Estilo: classes .eut-quickadd* (QuickAdd.css) — discreto dentro do card.

import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { addItemSchema } from "@shared/schemas";

interface QuickAddProps {
  placeholder: string;
  /** Texto do botão fechado quando "+ Adicionar" sozinho não diz o que é. */
  label?: string;
  pending?: boolean;
  onAdd: (title: string) => Promise<unknown>;
}

export function QuickAdd({ placeholder, label, pending, onAdd }: QuickAddProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const draftRevision = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending || submitting.current) return;
    const v = title.trim();
    if (!v) return;
    if (!addItemSchema.shape.title.safeParse(v).success) {
      setError("quickAdd.titleTooLong");
      input.current?.focus();
      return;
    }
    const revision = draftRevision.current;
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      await onAdd(v);
      // An edit made while saving belongs to the next capture, even if its text is identical.
      if (draftRevision.current === revision) setTitle("");
    } catch {
      setError("quickAdd.failed");
      if (draftRevision.current === revision) input.current?.focus();
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="eut-quickadd" onClick={() => setOpen(true)}>
        + {label ?? t("common.add")}
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="eut-quickadd-form">
      <input
        ref={input}
        autoFocus
        type="text"
        className="eut-quickadd-input"
        value={title}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => {
          draftRevision.current += 1;
          setTitle(e.target.value);
          setError(null);
        }}
        onBlur={() => !title.trim() && !submitting.current && setOpen(false)}
      />
      <button type="submit" className="eut-quickadd-submit" disabled={pending || saving}>
        {t("common.add")}
      </button>
      {error && (
        <p id={errorId} role="alert" className="eut-quickadd-error">
          {t(error)}
        </p>
      )}
    </form>
  );
}
