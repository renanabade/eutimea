// src/features/premium/PremiumCard.tsx: the standing invitation to the plan, for free accounts only: top of Settings
// and end of Progress. It opens the offer in place. Never on Today and never next to a lost streak.
import { useTranslation } from "react-i18next";
import { useBillingStatus } from "@/lib/assistant";
import { isNativeApp } from "@/lib/native";
import { settingsPlanText } from "@/i18n/settingsPlan";
import { usePremiumModal } from "./PremiumModal";
import styles from "./premiumCard.module.css";

export function PremiumCard() {
  const { t, i18n } = useTranslation();
  const copy = settingsPlanText(i18n.language);
  const billing = useBillingStatus();
  const premium = usePremiumModal();
  // While the offer is open it stays mounted, even if the plan changes underneath (purchase just confirmed).
  if (billing.data?.status !== "free") return premium.modal;
  // The free days exist only on the annual plan bought on the web, which is the one the offer opens with.
  const trial = isNativeApp() ? 0 : (billing.data.trial_days ?? 0);
  return (
    <section className={styles.card} aria-labelledby="premium-card-title">
      <div>
        <h2 id="premium-card-title">eutimea premium</h2>
        <p>{t("premium.card.text")}</p>
      </div>
      <button type="button" className="eut-btn-solid" onClick={premium.open}>
        {trial > 0 ? copy.confirmTrial.replace("{days}", String(trial)) : copy.learn}
      </button>
      {premium.modal}
    </section>
  );
}
