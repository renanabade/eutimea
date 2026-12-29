// src/features/today/WhatsNewNotice.tsx: what's new in this version, for existing accounts. Who sees it and when:
// whatsNewGate.ts (old account with a habit; one created after the launch records the milestone silently). A single
// 4-step window, always after ReformNotice and never on top of another open window. Android back closes the window,
// not the screen.
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { useAccountHint } from "@/lib/accountHints";
import { pushBackLayer } from "@/lib/backLayers";
import { useAnyOverlayOpen } from "@/lib/overlayPresence";
import { REFORM_NOTICE_HINT, useRetiredDataQuery } from "./ReformNotice";
import { whatsNewDecision } from "./whatsNewGate";
import styles from "./reformNotice.module.css";

const WHATS_NEW_HINT = "whats-new-2027-01";
const STEPS = ["routine", "studies", "coming", "share"] as const;

export function WhatsNewNotice({ hasRhythmItem }: { hasRhythmItem: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: user } = useAuth();
  const hint = useAccountHint(WHATS_NEW_HINT);
  const reformHint = useAccountHint(REFORM_NOTICE_HINT);
  const dialog = useRef<HTMLDialogElement>(null);
  const dismissedFresh = useRef<string | null>(null);
  const [step, setStep] = useState(0);
  const overlayOpen = useAnyOverlayOpen();
  const [deferred, setDeferred] = useState(false);

  const decision = user
    ? whatsNewDecision({ createdAt: user.created_at, isDemo: !!user.is_demo, hasRhythmItem })
    : "wait";
  const isReturning = decision === "show";

  // Silently marks new accounts (or ones created after the launch) so what's new never opens.
  useEffect(() => {
    if (!user || decision !== "silent" || hint.seen) return;
    if (dismissedFresh.current === user.id) return;
    dismissedFresh.current = user.id;
    hint.dismiss();
  }, [user, decision, hint]);

  const waitReformCheck = isReturning && !hint.seen && !reformHint.seen;
  const retired = useRetiredDataQuery(user?.id, waitReformCheck);
  const blockedByReform = waitReformCheck && (retired.isPending || !!retired.data?.has);
  const wanted = isReturning && !hint.seen && !blockedByReform;
  // Another window open at the moment this one would open: leave it for the next load.
  useEffect(() => {
    if (wanted && overlayOpen && !dialog.current?.open) setDeferred(true);
  }, [wanted, overlayOpen]);
  const open = wanted && !deferred && !overlayOpen;

  const close = () => {
    dialog.current?.close();
    setStep(0);
    hint.dismiss();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const node = dialog.current;
    if (open && node && !node.open) node.showModal();
  }, [open]);
  // Android back with the window open closes the window (F-07).
  useEffect(() => (open ? pushBackLayer(() => closeRef.current()) : undefined), [open]);

  if (!open) return null;

  const openCards = () => {
    close();
    void navigate({ to: "/areas" });
  };

  const last = step === STEPS.length - 1;
  const current = STEPS[step]!;

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="whats-new-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className={styles.topRow}>
        <span className={styles.badge}>{t("whatsNew.badge")}</span>
        <span className={styles.status}>{t("tour.progress", { step: step + 1, total: STEPS.length })}</span>
      </div>
      <p className={styles.title} id="whats-new-title">
        {t(`whatsNew.${current}.title`)}
      </p>
      <p className={styles.body}>{t(`whatsNew.${current}.body`)}</p>
      <div className={styles.dots} aria-hidden="true">
        {STEPS.map((key, idx) => (
          <i key={key} data-active={idx === step ? "1" : undefined} />
        ))}
      </div>
      <div className={styles.actions}>
        {last ? (
          <>
            <button type="button" className="eut-btn-solid" onClick={close}>
              {t("whatsNew.done")}
            </button>
            <button type="button" className="eut-btn-outline" onClick={openCards}>
              {t("whatsNew.openCards")}
            </button>
            <button type="button" className="eut-btn-outline" onClick={() => setStep(step - 1)}>
              {t("tour.back")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="eut-btn-solid" onClick={() => setStep(step + 1)}>
              {t("tour.next")}
            </button>
            {step > 0 && (
              <button type="button" className="eut-btn-outline" onClick={() => setStep(step - 1)}>
                {t("tour.back")}
              </button>
            )}
            <button type="button" className={styles.dismiss} onClick={close}>
              {t("tour.skip")}
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
