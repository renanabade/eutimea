import { useTranslation } from "react-i18next";
import { storeState, type StorePlatform } from "@/lib/appStores";
import { APP_STORE_BADGE_VISIBLE } from "@/lib/launchFlags";
import "./StoreButtons.css";

// O selo da App Store só aparece quando a flag é ligada (depois da aprovação da Apple); até lá, só o Android.
const PLATFORMS: StorePlatform[] = APP_STORE_BADGE_VISIBLE ? ["ios", "android"] : ["android"];

/** Os apps nativos liberados: botão da loja quando há link, aviso de data enquanto a revisão corre.
 *  Usa a paleta das superfícies públicas (--lp-*), então só cabe na landing, no login e em /app. */
export function StoreButtons({ className = "" }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const day = new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long" });
  return (
    <ul className={`eut-stores ${className}`.trim()}>
      {PLATFORMS.map((p) => {
        const state = storeState(p);
        const store = t(`app.store.${p}`);
        if (state.kind === "link") {
          return (
            <li key={p}>
              <a className="eut-store eut-store--live" href={state.url} target="_blank" rel="noopener noreferrer">
                <span className="eut-store-kicker">{t(`app.store.get.${p}`)}</span>
                <span className="eut-store-name">{store}</span>
              </a>
            </li>
          );
        }
        return (
          <li key={p}>
            <div className="eut-store">
              <span className="eut-store-kicker">{t(`app.platform.${p}`)}</span>
              <span className="eut-store-name">{store}</span>
              <span className="eut-store-when">
                {state.kind === "date" ? t("app.store.from", { date: day.format(state.from) }) : t("app.store.soon")}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
