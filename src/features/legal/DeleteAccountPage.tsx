// src/features/legal/DeleteAccountPage.tsx: /delete-account, public, no session. Account deletion URL requested by
// Google Play Data safety. Same frame as /support. The path in the app (Settings → Privacy and data → Delete
// account) follows SettingsPage.tsx.

import { useTranslation } from "react-i18next";
import { SUPPORT_EMAIL } from "@/components/PublicFooter";
import { LegalShell } from "./LegalPage";

export function DeleteAccountPage() {
  const { t } = useTranslation();
  return (
    <LegalShell title={t("deleteAccount.title")} lede={t("deleteAccount.lede")}>
      <section className="lg-sec">
        <h2 className="lg-sec-title">{t("deleteAccount.what.title")}</h2>
        <p className="lg-p">{t("deleteAccount.what.text")}</p>
      </section>
      <section className="lg-sec">
        <h2 className="lg-sec-title">{t("deleteAccount.app.title")}</h2>
        <p className="lg-p">{t("deleteAccount.app.text")}</p>
      </section>
      <section className="lg-sec">
        <h2 className="lg-sec-title">{t("deleteAccount.email.title")}</h2>
        <p className="lg-p">
          {t("deleteAccount.email.text")}{" "}
          <a className="lg-link" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
        </p>
      </section>
      <section className="lg-sec">
        <h2 className="lg-sec-title">{t("deleteAccount.after.title")}</h2>
        <p className="lg-p">{t("deleteAccount.after.text")}</p>
        <p className="lg-p">
          <a className="lg-link" href="/privacy">
            {t("support.legal.privacy")}
          </a>
        </p>
      </section>
    </LegalShell>
  );
}
