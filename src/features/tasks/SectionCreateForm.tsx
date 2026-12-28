import { useRef, type FormEvent, type KeyboardEvent } from "react";

export type SectionCreateLabels = { name: string; create: string; cancel: string };

export function SectionCreateForm({
  value,
  onChange,
  onConfirm,
  onCancel,
  pending = false,
  error = null,
  labels,
  compact = false,
  nested = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onConfirm: () => unknown;
  onCancel: () => void;
  pending?: boolean;
  error?: string | null;
  labels: SectionCreateLabels;
  compact?: boolean;
  nested?: boolean;
}) {
  const canConfirm = value.trim().length > 0 && !pending;
  const confirming = useRef(false);
  const confirm = () => {
    if (!canConfirm || confirming.current) return;
    confirming.current = true;
    try {
      void Promise.resolve(onConfirm()).then(
        () => {
          confirming.current = false;
        },
        () => {
          confirming.current = false;
        },
      );
    } catch (error) {
      confirming.current = false;
      throw error;
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    confirm();
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      confirm();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };

  const fields = (
    <>
      <input
        autoFocus
        className="tasks-section-input"
        value={value}
        placeholder={labels.name}
        aria-label={labels.name}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={keyDown}
      />
      <span className="tasks-section-create-actions">
        <button
          type={nested ? "button" : "submit"}
          className="tasks-section-create-confirm"
          disabled={!canConfirm}
          onClick={nested ? confirm : undefined}
        >
          {labels.create}
        </button>
        <button type="button" className="tasks-section-create-cancel" onClick={onCancel} disabled={pending}>
          {labels.cancel}
        </button>
      </span>
      {error && (
        <span className="tasks-section-create-error" role="alert">
          {error}
        </span>
      )}
    </>
  );

  const className = `tasks-section-create${compact ? " tasks-section-create--compact" : ""}`;
  return nested ? (
    <div className={className} aria-busy={pending}>
      {fields}
    </div>
  ) : (
    <form className={className} onSubmit={submit} aria-busy={pending}>
      {fields}
    </form>
  );
}
