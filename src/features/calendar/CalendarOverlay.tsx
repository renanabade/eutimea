import { useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/lib/useModalA11y";
import styles from "./calendar.module.css";

/** Temporary calendar layer. `sheet` anchors it at the bottom, as a sheet that slides up (mobile). */
export function CalendarOverlay({
  title,
  children,
  onClose,
  alert = false,
  sheet = false,
  heading,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  alert?: boolean;
  sheet?: boolean;
  heading?: ReactNode;
}) {
  const id = useId();
  const { t } = useTranslation();
  const ref = useModalA11y<HTMLDivElement>(onClose);
  return createPortal(
    <div
      className={`${styles.page} eut-dialog-backdrop eut-cal-overlay`}
      data-sheet={sheet ? "1" : "0"}
      onClick={onClose}
    >
      <div
        ref={ref}
        className="eut-cal-popover"
        data-sheet={sheet ? "1" : "0"}
        role={alert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {sheet && <span className="eut-cal-sheet-grip" aria-hidden="true" />}
        <header>
          {heading}
          <h2 id={id}>{title}</h2>
          <button
            type="button"
            className="eut-cal-overlay-close"
            aria-label={t("calendar.close")}
            title={t("calendar.close")}
            onClick={onClose}
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}
