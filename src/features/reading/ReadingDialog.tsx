import { useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/lib/useModalA11y";
import styles from "./reading.module.css";

export function ReadingDialog({
  title,
  busy,
  onClose,
  children,
}: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation(),
    id = useId();
  const ref = useModalA11y<HTMLDivElement>(() => {
    if (!busy) onClose();
  });
  return createPortal(
    <div
      className={styles.backdrop}
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        aria-busy={busy}
        ref={ref}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2 id={id}>{title}</h2>
          <button type="button" disabled={busy} aria-label={t("common.close")} onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}
