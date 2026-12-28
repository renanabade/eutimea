// Tutorial rápido em cinco passos, disponível em Ajustes → Ajuda.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import styles from "./reformNotice.module.css";

const STEPS = ["welcome", "rhythm", "today", "streak", "friends"] as const;

export function WelcomeTour() {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const node = dialog.current;
    if (open && node && !node.open) node.showModal();
  }, [open]);

  const close = () => {
    dialog.current?.close();
    setStep(0);
    setOpen(false);
  };
  const last = step === STEPS.length - 1;
  const name = STEPS[step]!;
  return (
    <>
      <button type="button" className="eut-btn-outline" onClick={() => setOpen(true)}>
        {t("tour.replay")}
      </button>
      {open && (
        <dialog
          ref={dialog}
          className={styles.dialog}
          aria-labelledby="welcome-tour-title"
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
        >
          <p className={styles.status}>{t("tour.progress", { step: step + 1, total: STEPS.length })}</p>
          <p className={styles.title} id="welcome-tour-title">
            {t(`tour.${name}.title`)}
          </p>
          <p className={styles.body}>{t(`tour.${name}.body`)}</p>
          <div className={styles.dots} aria-hidden="true">
            {STEPS.map((key, idx) => (
              <i key={key} data-active={idx === step ? "1" : undefined} />
            ))}
          </div>
          <div className={styles.actions}>
            <button type="button" className="eut-btn-solid" onClick={() => (last ? close() : setStep(step + 1))}>
              {t(last ? "tour.start" : "tour.next")}
            </button>
            {step > 0 && (
              <button type="button" className="eut-btn-outline" onClick={() => setStep(step - 1)}>
                {t("tour.back")}
              </button>
            )}
            {!last && (
              <button type="button" className={styles.dismiss} onClick={close}>
                {t("tour.skip")}
              </button>
            )}
          </div>
        </dialog>
      )}
    </>
  );
}
