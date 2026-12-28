import { useEffect, useRef, useState } from "react";
import { FounderBanner } from "@/features/founder/FounderBanner";
import { useTranslation } from "react-i18next";
import { useUIStore } from "@/lib/store";
import { PublicFooter, LangSelect, SUPPORT_EMAIL } from "@/components/PublicFooter";
import { BrandMark } from "@/components/BrandMark";
import { annualPerMonth, formatPrice, useVisitorPrice, type CountryPrice } from "@/lib/pricing";
import { ANNUAL_TRIAL_DAYS } from "@shared/pricing";
import { useAuth } from "@/lib/auth";
import { useBillingStatus } from "@/lib/assistant";
import { isNativeApp } from "@/lib/native";
import { APP_STORE_BADGE_VISIBLE, LANDING_SHOW_PRICES } from "@/lib/launchFlags";
import { useResolvedMode } from "@/theme/useResolvedMode";
import { LandingDemo } from "./LandingDemo";
import { LandingIcon } from "./LandingIcon";
import { useLandingMotion } from "./landingMotion";
import { LandingScreenDialog, LandingShotImage, type LandingFeature } from "./LandingScreens";
import { OfflineAssetsNotice } from "@/components/OfflineAssetsBar";
import { canAnnounceUpdate } from "@/lib/offlineAssets";
import { StoreButtons } from "@/components/StoreButtons";
import "./landing.css";

/**
 * The service worker opens "/" with the version already stored and downloads the new one in the background. On the
 * landing page there is no draft to lose: when the new version takes over the page (controllerchange), it reloads
 * if the person is still at the top; if already reading further down, it offers the app update bar. A first visit
 * (page without a worker) has nothing to update.
 */
function LandingUpdate() {
  const { t } = useTranslation();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const workers = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    const initial = workers?.controller;
    if (!workers || !initial || !canAnnounceUpdate()) return;
    const onChange = () => {
      if (!workers.controller || workers.controller === initial) return;
      if (window.scrollY < 80 && !document.querySelector("[role='dialog']")) window.location.reload();
      else setReady(true);
    };
    workers.addEventListener("controllerchange", onChange);
    return () => workers.removeEventListener("controllerchange", onChange);
  }, []);
  return ready ? (
    <OfflineAssetsNotice
      message={t("finance.sync.assetsUpdate")}
      action={t("finance.sync.assetsReload")}
      onAction={() => window.location.reload()}
    />
  ) : null;
}

// Today opens the page; here come the three parts that feed it, each with the real capture.
const FEATURES: LandingFeature[] = ["estudos", "ritmo", "calendario"];
// The rest of the app in text: it needs no capture to explain itself.
const MORE = ["tarefas", "compras", "compartilhar", "amigos"];

type Cycle = "annual" | "monthly";

/**
 * How much the annual plan saves over twelve monthly payments (integer %), always from the visitor's price tier.
 */
function annualDiscount(price: CountryPrice): number {
  const full = price.monthly * 12;
  return full > 0 && price.annual < full ? Math.round((1 - price.annual / full) * 100) : 0;
}

/**
 * Premium price line: only with LANDING_SHOW_PRICES on, and in a separate component so that the visitor price
 * lookup does not even happen while the values have not been authorized.
 */
function PremiumPrice({
  cycle,
  setCycle,
  trialDays,
}: {
  cycle: Cycle;
  setCycle: (cycle: Cycle) => void;
  trialDays: number;
}) {
  const { t } = useTranslation();
  const lng = useUIStore((s) => s.locale);
  const price = useVisitorPrice();
  const pct = annualDiscount(price);
  const money = (value: number) => formatPrice(value, price.currency, lng);
  return (
    <>
      <div className="ld-billing" role="group" aria-label={t("lp.price.billing")}>
        <button type="button" aria-pressed={cycle === "annual"} onClick={() => setCycle("annual")}>
          {t("lp.price.annual")}
          {pct > 0 && <span className="ld-save">{t("lp.price.saveBadge", { pct })}</span>}
        </button>
        <button type="button" aria-pressed={cycle === "monthly"} onClick={() => setCycle("monthly")}>
          {t("lp.price.monthly")}
        </button>
      </div>
      <div aria-live="polite">
        <p className="ld-price">
          {t("lp.price.perMonth", { price: money(cycle === "annual" ? annualPerMonth(price) : price.monthly) })}
        </p>
        <p className="ld-plan-intro">
          {cycle === "annual"
            ? t("lp.price.billedAnnual", { price: money(price.annual) })
            : t("lp.price.cancelAnytime")}
        </p>
        {cycle === "annual" && trialDays > 0 && (
          <p className="ld-plan-trial">{t("lp.price.trialLine", { days: trialDays })}</p>
        )}
      </div>
      <p className="ld-plan-intro">{t("lp.price.storeNote")}</p>
    </>
  );
}

/**
 * Where the premium card button goes. Without an account: the normal sign-up (no paywall before the first habit),
 * carrying the intent. With a free account: the plan in Settings, already on the cycle.
 */
export function premiumCtaHref(cycle: Cycle, loggedIn: boolean): string {
  return loggedIn ? `/settings?plan=${cycle}#settings-plan` : `/signup?intent=premium&cycle=${cycle}`;
}

function PremiumCta({ cycle, trialDays }: { cycle: Cycle; trialDays: number }) {
  const { t } = useTranslation();
  const user = useAuth().data;
  return user ? (
    <AccountPremiumCta cycle={cycle} trialDays={trialDays} />
  ) : (
    <a className="ld-btn ld-btn--primary" href={premiumCtaHref(cycle, false)}>
      {cycle === "annual" && trialDays > 0
        ? t("lp.price.premium.ctaTrial", { days: trialDays })
        : t("lp.price.premium.cta")}
      <LandingIcon name="arrow" />
    </a>
  );
}

/**
 * Logged-in account: whoever already has premium (subscription or lifetime) sees the neutral current plan state.
 */
function AccountPremiumCta({ cycle, trialDays }: { cycle: Cycle; trialDays: number }) {
  const { t } = useTranslation();
  const billing = useBillingStatus();
  if (billing.isPending)
    return (
      <span className="ld-btn ld-btn--quiet" aria-busy="true">
        {t("common.loading")}
      </span>
    );
  const active = billing.data?.status === "active" || billing.data?.status === "trialing";
  if (active)
    return (
      <a className="ld-btn ld-btn--quiet" href="/settings#settings-plan">
        {t("lp.price.premium.current")}
      </a>
    );
  const trial = billing.data?.trial_days ?? trialDays;
  return (
    <a className="ld-btn ld-btn--primary" href={premiumCtaHref(cycle, true)}>
      {cycle === "annual" && trial > 0 ? t("lp.price.premium.ctaTrial", { days: trial }) : t("lp.price.premium.cta")}
      <LandingIcon name="arrow" />
    </a>
  );
}

function PremiumPlan() {
  const { t } = useTranslation();
  const [cycle, setCycle] = useState<Cycle>("annual");
  // Free days of the first annual plan via web; the native app sells through the store (and does not even show the
  // landing).
  const trialDays = isNativeApp() ? 0 : ANNUAL_TRIAL_DAYS;
  return (
    <article className="ld-plan ld-plan--premium">
      <div className="ld-plan-top">
        <h3>
          {t("lp.price.premium.name")}
          <span className="ld-plan-tag">{t("lp.price.premium.tag")}</span>
        </h3>
      </div>
      <p className="ld-plan-intro">{t("lp.price.premium.subtitle")}</p>
      {LANDING_SHOW_PRICES && <PremiumPrice cycle={cycle} setCycle={setCycle} trialDays={trialDays} />}
      <ul className="ld-plan-list ld-plan-list--premium">
        {[1, 2, 3, 4, 5].map((n) => (
          <li key={n}>
            <LandingIcon name="check" />
            {t(`lp.price.premium.feature${n}`)}
          </li>
        ))}
      </ul>
      <div className="ld-plan-cta">
        <PremiumCta cycle={cycle} trialDays={trialDays} />
        <p className="ld-plan-note">{t("lp.price.premium.footnote")}</p>
      </div>
    </article>
  );
}

export function LandingPage() {
  const { t } = useTranslation();
  const lng = useUIStore((s) => s.locale);
  const setColorMode = useUIStore((s) => s.setColorMode);
  const mode = useResolvedMode();
  const [menuOpen, setMenuOpen] = useState(false);
  const [screen, setScreen] = useState<LandingFeature | null>(null);
  const headerRef = useRef<HTMLElement>(null);
  const motionRef = useRef<HTMLDivElement>(null);
  useLandingMotion(motionRef);
  const menuRef = useRef<HTMLButtonElement>(null);
  const navLinks = [
    ["#como-funciona", t("lp.nav.how")],
    ["#recursos", t("lp.nav.features")],
    ["#gratis", t("lp.nav.plan")],
    ["#duvidas", t("lp.nav.faq")],
  ];
  const cta = (
    <a className="ld-btn ld-btn--primary" href="/signup">
      {t("lp.hero.cta")}
      <LandingIcon name="arrow" />
    </a>
  );

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuRef.current?.focus();
      }
    };
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !headerRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const desktop = window.matchMedia("(min-width: 1001px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMenuOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeOutside);
    desktop.addEventListener("change", closeOnDesktop);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOutside);
      desktop.removeEventListener("change", closeOnDesktop);
    };
  }, [menuOpen]);

  return (
    <div className="eut-landing" ref={motionRef}>
      <FounderBanner path={window.location.pathname} />
      <LandingUpdate />
      <a className="ld-skip" href="#ld-content">
        {t("lp.skip")}
      </a>
      <header className="ld-header" ref={headerRef}>
        <div className="ld-container ld-nav">
          <a className="ld-brand" href="#inicio" aria-label="eutimea">
            <BrandMark />
            <span>eutimea</span>
          </a>
          <nav className="ld-nav-links" aria-label={t("landing.nav.aria")}>
            {navLinks.map(([href, label]) => (
              <a key={href} href={href}>
                {label}
              </a>
            ))}
          </nav>
          <div className="ld-nav-actions">
            <LangSelect className="ld-lang-corner" />
            <button
              className="ld-icon-btn ld-mode"
              type="button"
              onClick={() => setColorMode(mode === "dark" ? "light" : "dark")}
              aria-label={t(mode === "dark" ? "lp.theme.light" : "lp.theme.dark")}
            >
              <LandingIcon name={mode === "dark" ? "sun" : "moon"} />
            </button>
            <a className="ld-nav-login" href="/login">
              {t("landing.nav.login")}
            </a>
            <a className="ld-btn ld-btn--primary ld-nav-cta" href="/signup">
              {t("auth.register")}
            </a>
            <button
              ref={menuRef}
              type="button"
              className="ld-icon-btn ld-nav-toggle"
              aria-label={t(menuOpen ? "common.close" : "landing.nav.menu")}
              aria-expanded={menuOpen}
              aria-controls="ld-mobile-menu"
              onClick={() => setMenuOpen(!menuOpen)}
            >
              <LandingIcon name={menuOpen ? "close" : "menu"} />
            </button>
          </div>
        </div>
        {menuOpen && (
          <div className="ld-nav-panel" id="ld-mobile-menu">
            <nav aria-label={t("landing.nav.aria")}>
              {navLinks.map(([href, label]) => (
                <a key={href} href={href} onClick={() => setMenuOpen(false)}>
                  {label}
                </a>
              ))}
              <a href="/login">{t("landing.nav.login")}</a>
            </nav>
            <div className="ld-nav-panel-prefs">
              <LangSelect />
              <button
                className="ld-text-link"
                type="button"
                onClick={() => setColorMode(mode === "dark" ? "light" : "dark")}
              >
                <LandingIcon name={mode === "dark" ? "sun" : "moon"} />
                {t(mode === "dark" ? "lp.theme.light" : "lp.theme.dark")}
              </button>
            </div>
          </div>
        )}
      </header>

      <main id="ld-content" tabIndex={-1}>
        <section className="ld-hero" id="inicio" data-landing-section="hero">
          <div className="ld-container">
            <div className="ld-hero-copy">
              <h1>
                {t("lp.hero.title")} <span className="ld-hero-second">{t("lp.hero.focus")}</span>
              </h1>
              <div className="ld-hero-side">
                <p className="ld-lede">{t("lp.hero.lede")}</p>
                <div className="ld-ctas">
                  {cta}
                  <a className="ld-text-link" href="#como-funciona">
                    {t("lp.hero.how")}
                  </a>
                </div>
                <p className="ld-hero-note">{t("lp.hero.trust")}</p>
              </div>
            </div>
            <figure className="ld-screenshot">
              <LandingShotImage shot="hoje" lng={lng} mode={mode} alt={t("lp.hero.alt")} priority />
            </figure>
            <StoreButtons className="ld-stores" />
          </div>
        </section>

        <section className="ld-how ld-section" id="como-funciona" data-landing-section="how">
          <div className="ld-container ld-how-grid">
            <div className="ld-how-copy" data-reveal>
              <h2>{t("lp.how.title")}</h2>
              <ol className="ld-steps">
                {[1, 2, 3].map((n) => (
                  <li key={n}>
                    <h3>{t(`lp.how.${n}.title`)}</h3>
                    <p>{t(`lp.how.${n}.text`)}</p>
                  </li>
                ))}
              </ol>
            </div>
            <div data-reveal>
              <LandingDemo />
            </div>
          </div>
        </section>

        <section className="ld-tools ld-section" id="recursos" data-landing-section="features">
          <div className="ld-container">
            <h2 data-reveal>{t("lp.features.title")}</h2>
            <ul className="ld-rows">
              {FEATURES.map((id) => (
                <li key={id} className="ld-row" data-feature={id} data-reveal>
                  <div className="ld-row-copy">
                    <p className="ld-row-name">{t(`lp.feature.${id}.name`)}</p>
                    <h3>{t(`lp.feature.${id}.title`)}</h3>
                    <p className="ld-row-text">{t(`lp.feature.${id}.text`)}</p>
                  </div>
                  <button
                    type="button"
                    className="ld-row-shot"
                    onClick={() => setScreen(id)}
                    aria-label={`${t("lp.gallery.enlarge")}: ${t(`lp.feature.${id}.name`)}`}
                  >
                    <LandingShotImage shot={id} lng={lng} mode={mode} alt={t(`lp.feature.${id}.alt`)} />
                  </button>
                </li>
              ))}
            </ul>
            <dl className="ld-more" data-reveal>
              {MORE.map((id) => (
                <div key={id}>
                  <dt>{t(`lp.more.${id}.name`)}</dt>
                  <dd>{t(`lp.more.${id}.text`)}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="ld-pricing ld-section" id="gratis" data-landing-section="premium">
          <div className="ld-container">
            <div className="ld-section-head" data-reveal>
              <h2>{t("lp.price.title")}</h2>
              <p className="ld-lede">{t("lp.price.text")}</p>
            </div>
            <div className="ld-plans" data-reveal>
              <article className="ld-plan ld-plan--free">
                <h3>{t("lp.price.free.name")}</h3>
                <ul className="ld-plan-list">
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <li key={n}>
                      <LandingIcon name="check" />
                      {t(`lp.price.free.feature${n}`)}
                    </li>
                  ))}
                </ul>
                <p className="ld-plan-note">{t("lp.price.free.note")}</p>
                {cta}
              </article>
              <PremiumPlan />
            </div>
          </div>
        </section>

        <section className="ld-faq ld-section" id="duvidas" data-landing-section="faq">
          <div className="ld-container ld-faq-layout">
            <div className="ld-faq-intro" data-reveal>
              <h2>{t("lp.faq.title")}</h2>
              <p>{t("lp.faq.text")}</p>
              <a className="ld-text-link" href={`mailto:${SUPPORT_EMAIL}`}>
                {t("lp.faq.support")}
                <LandingIcon name="arrow" />
              </a>
            </div>
            <div className="ld-faq-list" data-reveal>
              {[1, 2, 3, 4, 5].map((n) => (
                <details key={n}>
                  <summary>{t(`lp.faq.q${n}`)}</summary>
                  <p>
                    {n === 3 ? t(APP_STORE_BADGE_VISIBLE ? "lp.faq.a3live" : "lp.faq.a3pending") : t(`lp.faq.a${n}`)}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="ld-end ld-section" data-landing-section="final-cta">
          <div className="ld-container" data-reveal>
            <h2>{t("lp.end.title")}</h2>
            <a className="ld-btn ld-btn--primary" href="/signup">
              {t("lp.end.cta")}
              <LandingIcon name="arrow" />
            </a>
            <StoreButtons className="ld-stores" />
          </div>
        </section>
      </main>
      <p className="ld-old">
        <a href="/support">{t("lp.old")}</a>
      </p>
      <PublicFooter />
      {screen && (
        <LandingScreenDialog
          shot={screen}
          lng={lng}
          mode={mode}
          alt={t(`lp.feature.${screen}.alt`)}
          onClose={() => setScreen(null)}
        />
      )}
    </div>
  );
}
