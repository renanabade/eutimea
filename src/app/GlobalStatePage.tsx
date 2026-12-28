import { useTranslation } from "react-i18next";
import "./globalStates.css";

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <div className="eut-global-state" role="status">
      <section className="eut-global-state-panel">
        <p className="eut-global-state-code" aria-hidden="true">
          404
        </p>
        <h1>{t("global.notFound.title")}</h1>
        <p>{t("global.notFound.text")}</p>
        <a className="eut-global-state-action" href="/">
          {t("global.notFound.action")}
        </a>
      </section>
    </div>
  );
}
