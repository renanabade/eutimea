import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { formatAccountDate, useAccountTimeZone } from "@/lib/accountTimeZone";
import {
  useBillingPortal,
  useBillingStatus,
  useCheckout,
  type BillingStatus,
  type BillingCycle,
} from "@/lib/assistant";
import { ApiError, isEmailNotVerified } from "@/lib/api";
import { annualPerMonth, formatPrice, priceForCountry } from "@/lib/pricing";
import { useModalA11y } from "@/lib/useModalA11y";
import { sessionEpoch } from "@/lib/sessionEpoch";
import { isNativeApp } from "@/lib/native";
import { usePaywallView } from "@/lib/productMetrics";
import { NativePremiumCheckout } from "@/features/onboarding/NativePremiumCheckout";
import { settingsPlanText } from "@/i18n/settingsPlan";
import styles from "./settings-plan.module.css";
import { LegalLink } from "@/components/LegalLink";

// Finance and the Assistant left the showcase in the 2026-11 redesign; whoever has the entitlement in the database
// loses nothing.
const FEATURES = ["themes", "statistics"] as const;
const CHECKOUT_EVENT = "eut:settings-checkout";
const checkoutMemory = new Map<string, string>();
type CheckoutState = "pending" | "cancel" | "confirmed" | "";
function readCheckout(userId: string): CheckoutState {
  let value = checkoutMemory.get(userId) ?? "";
  try {
    value = sessionStorage.getItem(`eut-settings-checkout:${userId}`) ?? value;
  } catch {
    /* This tab retains the checkpoint when storage is unavailable. */
  }
  return value === "pending" || value === "cancel" || value === "confirmed" ? value : "";
}
function writeCheckout(userId: string, value: CheckoutState) {
  checkoutMemory.set(userId, value);
  try {
    sessionStorage.setItem(`eut-settings-checkout:${userId}`, value);
  } catch {
    /* In-memory fallback above. */
  }
  window.dispatchEvent(new Event(CHECKOUT_EVENT));
}
function subscribeCheckout(listener: () => void) {
  window.addEventListener(CHECKOUT_EVENT, listener);
  return () => window.removeEventListener(CHECKOUT_EVENT, listener);
}
function useCheckoutState(userId: string) {
  return useSyncExternalStore(
    subscribeCheckout,
    useCallback(() => readCheckout(userId), [userId]),
    () => "" as CheckoutState,
  );
}
function planActive(data?: BillingStatus) {
  return data?.status === "active" || data?.status === "trialing";
}
function canSubscribe(data?: BillingStatus) {
  return data && ["free", "canceled", "incomplete_expired", "expired"].includes(data.status);
}
function billingUnavailable(query: {
  isError: boolean;
  isLoading: boolean;
  fetchStatus: string;
  data?: BillingStatus;
}) {
  return query.isError || query.fetchStatus === "paused" || (!query.data && !query.isLoading);
}
function countryName(country: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(country) ?? country;
  } catch {
    return country;
  }
}

function planLabel(data: BillingStatus | undefined, copy: ReturnType<typeof settingsPlanText>) {
  if (!data) return copy.unknown;
  // An active lifetime plan comes before any subscription state (including a closed Stripe one).
  if (data.lifetime && planActive(data)) return copy.lifetime;
  if (data.cancel_at_period_end && planActive(data)) return copy.ending;
  if (data.status === "free") return copy.free;
  if (data.status === "incomplete_expired") return copy.expired;
  // Expired store subscription: the plan does not come back on its own; the person subscribes again or restores.
  if (data.status === "expired") return copy.nativeExpired;
  return copy[data.status] ?? copy.unknown;
}

function BillingFailure({ busy, retry }: { busy: boolean; retry: () => void }) {
  const { i18n } = useTranslation();
  const copy = settingsPlanText(i18n.language);
  return (
    <div className={styles.notice} role="alert">
      <p>{copy.unavailable}</p>
      <button type="button" className="eut-btn-outline" disabled={busy} onClick={retry}>
        {copy.retry}
      </button>
    </div>
  );
}

/** Compact account summary, with the same status source as the full section. */
/** How much the annual plan saves over twelve monthly payments, in whole %; 0 when it saves nothing. */
function annualSaving(price: { monthly: number; annual: number }): number {
  const full = price.monthly * 12;
  return full > 0 && price.annual < full ? Math.round((1 - price.annual / full) * 100) : 0;
}
export function SettingsPlanSummary() {
  const { i18n } = useTranslation();
  const copy = settingsPlanText(i18n.language);
  const billing = useBillingStatus();
  const state = useCheckoutState(useAuth().data?.id ?? "");
  return (
    <a className={styles.summary} href="#settings-plan">
      {billingUnavailable(billing)
        ? copy.unknown
        : billing.isLoading
          ? copy.loading
          : state === "pending"
            ? copy.incomplete
            : planLabel(billing.data, copy)}
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}

function PlanManagement({ data }: { data: BillingStatus }) {
  const { i18n } = useTranslation();
  const copy = settingsPlanText(i18n.language);
  const portal = useBillingPortal();
  const [error, setError] = useState(false);
  async function openPortal() {
    const epoch = sessionEpoch();
    setError(false);
    try {
      const result = await portal.mutateAsync();
      // Same-tab navigation isn't blocked as a popup after an asynchronous request.
      if (epoch === sessionEpoch()) window.location.assign(result.url);
    } catch {
      if (epoch === sessionEpoch()) setError(true);
    }
  }
  if (data.status === "expired") return null;
  if (data.provider === "app_store" || data.provider === "play_store") {
    const store = data.provider === "app_store" ? "App Store" : "Google Play";
    const url =
      data.provider === "app_store"
        ? "https://apps.apple.com/account/subscriptions"
        : "https://play.google.com/store/account/subscriptions";
    return (
      <div className={styles.management}>
        <p>{copy.storeHint.replace("{store}", store)}</p>
        <a className="eut-btn-outline" href={url} target="_blank" rel="noreferrer">
          {copy.storeManage.replace("{store}", store)} ↗
        </a>
      </div>
    );
  }
  // In the app, a subscription paid on the web is honored, but the app does not point to another way to pay
  // (App Review 3.1.1; Google Play payments policy).
  if (data.provider === "stripe" && isNativeApp()) return <p className={styles.hint}>{copy.webManaged}</p>;
  if (data.provider === "stripe")
    return (
      <div className={styles.management}>
        <p>{copy.manageHint}</p>
        <button type="button" className="eut-btn-outline" disabled={portal.isPending} onClick={() => void openPortal()}>
          {portal.isPending ? copy.loading : copy.manage}
        </button>
        {error && <p role="alert">{copy.portalError}</p>}
      </div>
    );
  return planActive(data) ? (
    <p className={styles.hint}>{data.lifetime ? copy.lifetimeHint : copy.grantedHint}</p>
  ) : null;
}

function PaymentNotice({ userId }: { userId: string }) {
  const { i18n } = useTranslation();
  const copy = settingsPlanText(i18n.language);
  const billing = useBillingStatus();
  const state = useCheckoutState(userId);
  if (!state) return null;
  if (state !== "pending")
    return (
      <p className={styles.notice} role="status">
        {state === "confirmed" ? copy.confirmed : copy.checkoutCanceled}
      </p>
    );
  return (
    <div className={styles.notice} role="status">
      <p>{copy.pending}</p>
      <p className={styles.hint}>{copy.pendingHint}</p>
      <button
        type="button"
        className="eut-btn-outline"
        disabled={billing.isFetching}
        onClick={() => void billing.refetch()}
      >
        {copy.check}
      </button>
    </div>
  );
}

export function SettingsPlan({ onOpenPremium }: { onOpenPremium: () => void }) {
  const { t, i18n } = useTranslation();
  const copy = settingsPlanText(i18n.language);
  const user = useAuth().data;
  const billing = useBillingStatus();
  const navigate = useNavigate();
  const state = useCheckoutState(user?.id ?? "");
  const data = billing.data;

  useEffect(() => {
    if (!user?.id) return;
    const params = new URLSearchParams(window.location.search);
    const result = params.get("checkout");
    if (result !== "success" && result !== "cancel") return;
    writeCheckout(user.id, result === "success" ? "pending" : "cancel");
    void billing.refetch();
    params.delete("checkout");
    void navigate({ to: "/settings", search: Object.fromEntries(params), hash: "settings-plan", replace: true });
  }, [user?.id, billing.refetch, navigate]);

  useEffect(() => {
    if (!user?.id || state !== "pending" || billingUnavailable(billing) || billing.isFetching) return;
    // A checkout URL never grants access. Only a confirmed server entitlement does.
    if (planActive(data) && data?.entitlement) writeCheckout(user.id, "confirmed");
    else if (data?.status === "canceled" || data?.status === "incomplete_expired") writeCheckout(user.id, "");
  }, [user?.id, state, data, billing.isError, billing.isFetching, billing.fetchStatus, billing.isLoading]);

  const accountZone = useAccountTimeZone();
  useEffect(() => {
    if (state !== "pending") return;
    const deadline = Date.now() + 60_000;
    const timer = window.setInterval(() => {
      if (Date.now() < deadline) void billing.refetch();
      else window.clearInterval(timer);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [state, billing.refetch]);

  // The plan date in the account's time zone (Settings), like the rest of the app.
  const dateText = formatAccountDate(data?.current_period_end, i18n.language, accountZone);
  const owned = FEATURES.filter((feature) => data?.features[feature]);

  return (
    <section
      id="settings-plan"
      className={`eut-settings-section ${styles.section}`}
      aria-labelledby="settings-plan-title"
    >
      <header className="eut-settings-head">
        <h2 id="settings-plan-title" className="label">
          {copy.title}
        </h2>
      </header>
      {billingUnavailable(billing) ? (
        <BillingFailure busy={billing.isFetching} retry={() => void billing.refetch()} />
      ) : billing.isLoading ? (
        <p role="status">{copy.loading}</p>
      ) : (
        data && (
          <>
            <div className={styles.planLine}>
              <div>
                <h3 className={styles.planName}>{state === "pending" ? copy.incomplete : planLabel(data, copy)}</h3>
                <p className={styles.hint}>
                  {planActive(data) ? copy.paidHint : canSubscribe(data) ? copy.freeHint : copy.problemHint}
                </p>
              </div>
              {canSubscribe(data) && state !== "pending" && (
                <button type="button" className="eut-btn-outline" onClick={onOpenPremium}>
                  {copy.learn}
                </button>
              )}
            </div>
            {(dateText || data.cycle) && (
              <p className={styles.meta}>
                {data.cycle && <span>{copy.cycle.replace("{cycle}", t(`welcome.${data.cycle}`))}</span>}
                {dateText && (
                  <span>
                    {(data.status === "expired"
                      ? copy.expiredOn
                      : data.cancel_at_period_end
                        ? copy.ends
                        : data.provider === "stripe" && planActive(data)
                          ? copy.renews
                          : copy.until
                    ).replace("{date}", dateText)}
                  </span>
                )}
              </p>
            )}
            {!planActive(data) && owned.length > 0 && (
              <p className={styles.hint}>
                {copy.individual.replace(
                  "{features}",
                  owned.map((feature) => t(`welcome.premium.${feature}`)).join(", "),
                )}
              </p>
            )}
            <PlanManagement data={data} />
          </>
        )
      )}
      {user && <PaymentNotice userId={user.id} />}
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{copy.statistics}</span>
          <span className="hint">{copy.statsHint}</span>
        </div>
        {data?.features.statistics ? (
          <Link className="eut-btn-outline" to="/statistics">
            {copy.openStats}
          </Link>
        ) : (
          <button
            type="button"
            className="eut-btn-outline"
            disabled={billing.isLoading || billingUnavailable(billing)}
            onClick={onOpenPremium}
          >
            {copy.seeStats}
          </button>
        )}
      </div>
    </section>
  );
}

/** Explicit offer shared by Settings and blocked theme previews, never an Assistant conversation. */
/**
 * The cycle starts on annual (better value and with the free days on the web). `inline`: opened in context
 * (Progress, Statistics, milestone), without taking the person to Settings. In the native app the purchase is
 * always the store's (NativePremiumCheckout), never the web payment.
 */
export function SettingsPremiumOffer({
  onClose,
  initialCycle = "annual",
  inline = false,
}: {
  onClose: () => void;
  initialCycle?: BillingCycle;
  inline?: boolean;
}) {
  usePaywallView();
  const { t, i18n } = useTranslation();
  const copy = settingsPlanText(i18n.language);
  const user = useAuth().data;
  const billing = useBillingStatus();
  const checkout = useCheckout();
  const state = useCheckoutState(user?.id ?? "");
  const [cycle, setCycle] = useState<BillingCycle>(initialCycle);
  const [error, setError] = useState<"email" | "existing" | "checkout" | null>(null);
  const [checking, setChecking] = useState(false);
  const titleId = useId();
  const cycleId = useId();
  const intent = useRef(0);
  useEffect(
    () => () => {
      intent.current += 1;
    },
    [],
  );
  const close = useCallback(() => {
    intent.current += 1;
    onClose();
  }, [onClose]);
  const ref = useModalA11y<HTMLDivElement>(close);
  const price = priceForCountry(user?.price_country);
  const busy = checkout.isPending || checking;
  const data = billing.data;
  const trial = cycle === "annual" ? (data?.trial_days ?? 0) : 0;
  const amount = (option: BillingCycle) => formatPrice(price[option], price.currency, i18n.language);

  async function subscribe() {
    if (busy || !user || state === "pending" || billingUnavailable(billing)) return;
    const epoch = sessionEpoch();
    const requestIntent = intent.current;
    const stillRequested = () => epoch === sessionEpoch() && requestIntent === intent.current;
    setError(null);
    setChecking(true);
    try {
      const current = await billing.refetch();
      if (!stillRequested()) return;
      if (billingUnavailable(current) || !current.data) throw new Error("billing_unavailable");
      if (!canSubscribe(current.data)) {
        setError("existing");
        return;
      }
      const result = await checkout.mutateAsync({ cycle, return_to: "settings" });
      if (stillRequested()) window.location.assign(result.url);
    } catch (cause) {
      if (!stillRequested()) return;
      if (cause instanceof ApiError && cause.message === "subscription_pending") writeCheckout(user!.id, "pending");
      setError(
        isEmailNotVerified(cause)
          ? "email"
          : cause instanceof ApiError &&
              ["subscription_exists", "subscription_pending", "billing_busy"].includes(cause.message)
            ? "existing"
            : "checkout",
      );
      if (cause instanceof ApiError && cause.status === 409) void billing.refetch();
    } finally {
      if (stillRequested()) setChecking(false);
    }
  }

  return createPortal(
    <div
      className={styles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className={styles.offer} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={ref}>
        <header className={styles.offerHead}>
          <div>
            <h2 id={titleId}>eutimea premium</h2>
            <p>{copy.offerIntro}</p>
          </div>
          <button type="button" className={styles.close} aria-label={t("common.close")} onClick={close}>
            ×
          </button>
        </header>
        <div className={styles.features}>
          {FEATURES.map((feature) => (
            <section key={feature}>
              <h3>{t(`welcome.premium.${feature}`)}</h3>
              <p>{copy[feature === "statistics" ? "statisticsFeature" : feature]}</p>
              {data?.features[feature] && <small>{copy.available}</small>}
            </section>
          ))}
          <section>
            <h3>{copy.freezesTitle}</h3>
            <p>{copy.freezes}</p>
            {planActive(data) && <small>{copy.available}</small>}
          </section>
        </div>
        {billingUnavailable(billing) ? (
          <BillingFailure busy={billing.isFetching} retry={() => void billing.refetch()} />
        ) : billing.isLoading ? (
          <p role="status">{copy.loading}</p>
        ) : planActive(data) ? (
          <>
            <p role="status">{copy.active}</p>
            {data && <PlanManagement data={data} />}
          </>
        ) : state === "pending" ? (
          <PaymentNotice userId={user?.id ?? ""} />
        ) : !canSubscribe(data) ? (
          <>
            {data && (
              <>
                <p>{copy.problemHint}</p>
                <PlanManagement data={data} />
              </>
            )}
          </>
        ) : isNativeApp() ? (
          <NativePremiumCheckout
            onSuccess={() => {
              void billing.refetch();
            }}
          />
        ) : (
          <>
            <fieldset className={styles.cycles} disabled={busy}>
              <legend>{t("welcome.billingCycle")}</legend>
              {(["annual", "monthly"] as const).map((option) => (
                <label key={option} className={styles.cycle} data-selected={cycle === option || undefined}>
                  <input
                    type="radio"
                    name={cycleId}
                    value={option}
                    checked={cycle === option}
                    onChange={() => setCycle(option)}
                  />
                  <span>
                    <span className={styles.cycleName}>{t(`welcome.${option}`)}</span>
                    <strong>{amount(option)}</strong>
                    <small>
                      {option === "monthly"
                        ? t("welcome.monthlyCharge")
                        : t("welcome.annualEquivalent", {
                            price: formatPrice(annualPerMonth(price), price.currency, i18n.language),
                          })}
                    </small>
                    {option === "annual" && annualSaving(price) > 0 && (
                      <em className={styles.saving}>{copy.bestValue.replace("{pct}", String(annualSaving(price)))}</em>
                    )}
                  </span>
                </label>
              ))}
            </fieldset>
            <p className={styles.disclosure}>
              {(cycle === "monthly"
                ? copy.confirmMonthly
                : trial
                  ? copy.confirmAnnualTrial.replace("{days}", String(trial))
                  : copy.confirmAnnual
              ).replace("{price}", amount(cycle))}
              {price.country && (
                <> {copy.priceCountry.replace("{country}", countryName(price.country, i18n.language))}</>
              )}
            </p>
            <p className={styles.terms}>
              <LegalLink page="terms">{t("welcome.terms")}</LegalLink>
              <LegalLink page="privacy">{t("welcome.privacy")}</LegalLink>
            </p>
            <button
              type="button"
              className={`eut-btn-solid ${styles.subscribe}`}
              disabled={busy || !user}
              onClick={() => void subscribe()}
            >
              {busy ? t("common.loading") : trial ? copy.confirmTrial.replace("{days}", String(trial)) : copy.confirm}
            </button>
            {trial > 0 && <p className={styles.hint}>{copy.trialToday.replace("{price}", amount("annual"))}</p>}
          </>
        )}
        {error && (
          <p className={styles.notice} role="alert">
            {error === "email" ? copy.emailRequired : error === "existing" ? copy.existing : copy.checkoutError}
          </p>
        )}
        <p className={styles.indie}>{copy.indie}</p>
        <button type="button" className={styles.back} onClick={close}>
          {inline ? copy.closeInline : copy.close}
        </button>
      </div>
    </div>,
    document.body,
  );
}
