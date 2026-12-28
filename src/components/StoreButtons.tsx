import { useTranslation } from "react-i18next";
import { storeState, type StorePlatform } from "@/lib/appStores";
import { APP_STORE_BADGE_VISIBLE } from "@/lib/launchFlags";
import "./StoreButtons.css";

// The App Store badge only appears once the flag is turned on (after Apple's approval); until then, only Android.
const PLATFORMS: StorePlatform[] = APP_STORE_BADGE_VISIBLE ? ["ios", "android"] : ["android"];

/**
 * The released native apps: store button when there is a link, date notice while the review runs. Uses the public
 * surfaces palette (--lp-*), so it only fits on the landing, login and /app.
 */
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
