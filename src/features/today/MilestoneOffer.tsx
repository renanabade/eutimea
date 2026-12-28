// src/features/today/MilestoneOffer.tsx: the premium invitation, only once, after the first streak week. Appears on
// an achievement (day already counted), never on a loss, and disappears on tapping any button. The plan opens right
// there, without leaving Today.
import { useTranslation } from "react-i18next";
import { usePremiumModal } from "@/features/premium/PremiumModal";
import { useAccountStreak } from "@/lib/completion";
import { useAccountHint } from "@/lib/accountHints";
import { FREEZE_CAP_PREMIUM } from "@shared/accountStreak";
import styles from "./reformNotice.module.css";

export function MilestoneOffer() {
  const { t } = useTranslation();
  const { data } = useAccountStreak();
  const hint = useAccountHint("premium-offer-week");
  const premium = usePremiumModal();
  if (premium.modal) return premium.modal;
  if (!data || hint.seen || data.progress_hidden || !data.today_credited) return null;
  if (!data.milestones.achieved.includes(7) || data.freezes.cap >= FREEZE_CAP_PREMIUM) return null;
  return (
    <section className={styles.notice} aria-labelledby="milestone-offer-title">
      <p className={styles.title} id="milestone-offer-title">
        {t("offer.week.title")}
      </p>
      <p className={styles.body}>{t("offer.week.body")}</p>
      <div className={styles.actions}>
        <button
          type="button"
          className="eut-btn-solid"
          onClick={() => {
            hint.dismiss();
            premium.open();
          }}
        >
          {t("offer.week.action")}
        </button>
        <button type="button" className={styles.dismiss} onClick={() => hint.dismiss()}>
          {t("offer.week.later")}
        </button>
      </div>
    </section>
  );
}
