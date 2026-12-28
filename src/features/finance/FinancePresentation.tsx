import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/BrandMark";
import styles from "./finance.module.css";

export function FinanceApresentacao({ onSubscribe }: { onSubscribe: () => void }) {
  const { t } = useTranslation();
  return (
    <section className={`${styles.page} eut-finance-page`}>
      <div className={styles.wrap}>
        <div className={styles.pitch}>
          <BrandMark size={40} className={styles.pitchMark} />
          <h1 className={styles.pitchTitle}>{t("finance.pitch.title")}</h1>
          <p className={styles.pitchLead}>{t("finance.pitch.lead")}</p>
          <ul className={styles.pitchList}>
            <li>{t("finance.pitch.b1")}</li>
            <li>{t("finance.pitch.b2")}</li>
            <li>{t("finance.pitch.b3")}</li>
          </ul>
          <button type="button" className={styles.pitchCta} onClick={onSubscribe}>
            {t("finance.pitch.cta")}
          </button>
        </div>
      </div>
    </section>
  );
}
