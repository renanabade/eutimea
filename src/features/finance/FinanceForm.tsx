import { useModalA11y } from "@/lib/useModalA11y";
import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import { createPortal } from "react-dom";
import { amountInputError, cleanAmountInput, centsToAmountInput } from "@/lib/money";
import styles from "./finance.module.css";

export function Modal({
  titulo,
  sub,
  largo,
  onClose,
  children,
  acoes,
}: {
  titulo: string;
  sub?: string;
  largo?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  acoes: React.ReactNode;
}) {
  const ref = useModalA11y<HTMLDivElement>(onClose);
  // Outside the page stacking context, like Sheet: the modal also covers the navigation.
  return createPortal(
    <div
      className={`${styles.page} ${styles.modalBack}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={styles.modal}
        data-wide={largo ? "1" : "0"}
        role="dialog"
        aria-modal="true"
        aria-label={titulo}
        tabIndex={-1}
        ref={ref}
      >
        <div className={styles.modalHead}>
          <div>
            <h2 className={styles.modalTitle}>{titulo}</h2>
            {sub && <p className={styles.modalSub}>{sub}</p>}
          </div>
        </div>
        <div className={styles.modalBody}>{children}</div>
        <div className={styles.modalActions}>{acoes}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Campo({ rotulo, cheio, children }: { rotulo: string; cheio?: boolean; children: React.ReactNode }) {
  return (
    <label className={`${styles.field}${cheio ? ` ${styles.full}` : ""}`}>
      <span>{rotulo}</span>
      {children}
    </label>
  );
}

/**
 * Amount field: the person types as they speak ("10" = 10,00). With text, shows why it cannot be saved (negative,
 * zero, text, above the ceiling); the form blocks Save for the same error.
 */
export function CampoValor({
  moeda,
  valor,
  onChange,
  autoFocus,
  rotulo,
}: {
  moeda: string;
  valor: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  rotulo?: string;
}) {
  const { t, i18n } = useTranslation();
  const simbolo = useMemo(() => {
    try {
      return (
        new Intl.NumberFormat(i18n.language, { style: "currency", currency: moeda })
          .formatToParts(0)
          .find((p) => p.type === "currency")?.value ?? moeda
      );
    } catch {
      return moeda;
    }
  }, [moeda, i18n.language]);
  const erro = valor.trim() ? amountInputError(valor, i18n.language, moeda) : null;
  return (
    <>
      <div className={styles.money}>
        <span aria-hidden="true">{simbolo}</span>
        <input
          value={valor}
          onChange={(e) => onChange(cleanAmountInput(e.target.value))}
          inputMode="decimal"
          placeholder={centsToAmountInput(0, i18n.language, moeda)}
          autoFocus={autoFocus}
          aria-label={`${rotulo ?? t("finance.field.amount")} (${simbolo})`}
          aria-invalid={!!erro}
        />
      </div>
      {erro && (
        <p className={styles.fieldHint} role="alert">
          {t(`finance.amount.err.${erro}`)}
        </p>
      )}
    </>
  );
}
