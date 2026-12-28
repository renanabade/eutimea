// Founder Batch 2027 banner: web only (eutimea.com), on the landing page and on the logged-in app screens. The rule
// lives in bannerRule.ts; the API decides whether the batch is on and has spots.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isNativeApp } from "@/lib/native";
import { useAuth } from "@/lib/auth";
import { useBillingStatus } from "@/lib/assistant";
import { bannerAllowedHere, founderAudience, founderBannerCopy, showFounderBanner } from "./bannerRule";
import styles from "./FounderBanner.module.css";

const DISMISS_KEY = "eut:founder-2027-banner-closed";

function readDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

let apiAnswer: Promise<boolean> | undefined;
function fetchBanner(): Promise<boolean> {
  apiAnswer ??= fetch("/api/public/founder", { credentials: "omit", headers: { accept: "application/json" } })
    .then((res) => (res.ok ? res.json() : null))
    .then((body: { banner?: unknown } | null) => body?.banner === true)
    .catch(() => false);
  return apiAnswer;
}

export function FounderBanner({ path }: { path: string }) {
  const { t, i18n } = useTranslation();
  const [apiBanner, setApiBanner] = useState(false);
  const [dismissed, setDismissed] = useState(readDismissed);
  const base = {
    native: isNativeApp(),
    hostname: window.location.hostname,
    dev: import.meta.env.DEV,
    path,
    search: window.location.search,
  };
  const allowed = bannerAllowedHere(base);
  const auth = useAuth();
  const signedIn = !!auth.data;
  // The plan is only queried when the banner could appear for a logged-in account.
  const billing = useBillingStatus({ enabled: allowed && !dismissed && signedIn });
  const account = founderAudience(
    { pending: auth.data === undefined && auth.isPending, signedIn },
    {
      pending: billing.isPending,
      failed: billing.isError,
      status: billing.data?.status,
      lifetime: billing.data?.lifetime,
    },
  );

  useEffect(() => {
    if (!allowed || dismissed) return;
    let alive = true;
    void fetchBanner().then((value) => {
      if (alive) setApiBanner(value);
    });
    return () => {
      alive = false;
    };
  }, [allowed, dismissed]);

  const now = Date.now();
  if (!showFounderBanner({ ...base, apiBanner, now, dismissed, account })) return null;
  const copy = founderBannerCopy(i18n.language, now);
  const close = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* storage unavailable: closes only for this visit */
    }
  };
  return (
    <div className={styles.banner} role="region" aria-label={copy.action}>
      <a className={styles.link} href={copy.href}>
        <span>{copy.text}</span> <span className={styles.action}>→ {copy.action}</span>
      </a>
      <button type="button" className={styles.close} onClick={close} aria-label={t("common.close")}>
        ×
      </button>
    </div>
  );
}
