import { Capacitor } from "@capacitor/core";
import { recordProductMetric } from "./productMetrics";
import type { PurchasesPackage } from "@revenuecat/purchases-capacitor";
import { api } from "./api";

type NativeConfig =
  | { available: false }
  | {
      available: true;
      api_key: string;
      monthly_product_id: string;
      annual_product_id: string;
    };
export type NativePlanOffer = {
  cycle: "monthly" | "annual";
  price: string;
  currency: string;
  productId: string;
  package: PurchasesPackage;
};
export type NativeOffers = { monthly: NativePlanOffer; annual: NativePlanOffer };
export type NativePurchaseResult = {
  active: boolean;
  expires_at: string | null;
  store: "app_store" | "play_store" | null;
};

const pendingKey = (userId: string) => `eutimea:native-purchase-pending:${userId}`;
/**
 * An uncertain purchase stays marked for 30 min: plenty of time for the store to confirm (including slow payment),
 * without trapping the person. Past the deadline the mark drops; if there was a purchase, Restore or the webhook
 * finds it, because the entitlement always comes from the server.
 */
export const NATIVE_PURCHASE_PENDING_TIMEOUT_MS = 30 * 60_000;
const pendingInMemory = new Map<string, number>();
function readPendingSince(userId: string): number | null {
  const remembered = pendingInMemory.get(userId);
  if (remembered !== undefined) return remembered;
  let stored: string | null;
  try {
    stored = localStorage.getItem(pendingKey(userId));
  } catch {
    return null;
  }
  if (stored === null) return null;
  let since: number | null = null;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (
      parsed &&
      typeof parsed === "object" &&
      "since" in parsed &&
      typeof parsed.since === "number" &&
      Number.isFinite(parsed.since)
    )
      since = parsed.since;
  } catch {
    /* Old ("1") or unreadable mark: counts from now. */
  }
  if (since === null) {
    since = Date.now();
    writePending(userId, since);
  }
  pendingInMemory.set(userId, since);
  return since;
}
function writePending(userId: string, since: number | null): void {
  if (since === null) pendingInMemory.delete(userId);
  else pendingInMemory.set(userId, since);
  try {
    if (since === null) localStorage.removeItem(pendingKey(userId));
    else localStorage.setItem(pendingKey(userId), JSON.stringify({ since }));
  } catch {
    /* Server remains authoritative. */
  }
}
/** Drops the expired mark and says whether it dropped one, so the screen can suggest Restore. */
export function expireNativePurchasePending(userId: string, now = Date.now()): boolean {
  const since = readPendingSince(userId);
  if (since === null || now - since < NATIVE_PURCHASE_PENDING_TIMEOUT_MS) return false;
  writePending(userId, null);
  return true;
}
export function hasPendingNativePurchase(userId: string): boolean {
  expireNativePurchasePending(userId);
  return readPendingSince(userId) !== null;
}
function setPendingNativePurchase(userId: string, pending: boolean): void {
  if (!pending) writePending(userId, null);
  else if (!hasPendingNativePurchase(userId)) writePending(userId, Date.now());
}

export async function syncNativePurchase(userId: string, reconcileMissing = false): Promise<NativePurchaseResult> {
  const result = await api.post<NativePurchaseResult>("/native-purchases/sync", {});
  if (result.active) setPendingNativePurchase(userId, false);
  else if (reconcileMissing && hasPendingNativePurchase(userId)) {
    try {
      const { purchases } = await purchasesFor(userId);
      const { customerInfo } = await purchases.getCustomerInfo();
      if (!customerInfo.entitlements.active.premium) setPendingNativePurchase(userId, false);
    } catch {
      /* Store state is unknown: keep the purchase pending (the timeout still applies). */
    }
  }
  return result;
}

function definitelyNoPurchase(error: unknown): boolean {
  if (nativePurchaseCanceled(error)) return true;
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  // RevenueCat SDK: disallowed, invalid, unavailable, ineligible, misconfigured, unsupported.
  return ["1", "3", "4", "5", "18", "23", "24"].includes(String(error.code));
}

/**
 * Each store step has a deadline (#144): in Apple's review, `getOfferings` on iPad never returned and the screen
 * stayed on "Consultando a loja…". When it times out it becomes a failure with "Tentar novamente", never an
 * infinite wait.
 */
export const STORE_STEP_TIMEOUT_MS = 10_000;

export function withStoreTimeout<T>(promise: Promise<T>, stage: string, ms = STORE_STEP_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout:${stage}`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// Returned inside an object: the RevenueCat plugin is a Capacitor Proxy, and resolving a promise
// with it directly waits forever for a native "then" (see nativeNotificationsBridge.tsx).
async function purchasesFor(userId: string) {
  const { Purchases } = await import("@revenuecat/purchases-capacitor");
  const { isConfigured } = await Purchases.isConfigured();
  if (!isConfigured) throw new Error("native_purchase_not_initialized");
  const identity = await Purchases.getAppUserID();
  if (identity.appUserID !== userId) await Purchases.logIn({ appUserID: userId });
  if ((await Purchases.getAppUserID()).appUserID !== userId) throw new Error("native_purchase_identity_mismatch");
  return { purchases: Purchases };
}

async function readNativeConfig(): Promise<NativeConfig> {
  const platform = Capacitor.getPlatform();
  if (!Capacitor.isNativePlatform() || (platform !== "ios" && platform !== "android")) return { available: false };
  return api.get<NativeConfig>(`/native-purchases/config?platform=${platform}`);
}

async function openNativePurchases(userId: string, config: Extract<NativeConfig, { available: true }>) {
  const { Purchases } = await import("@revenuecat/purchases-capacitor");
  const { isConfigured } = await withStoreTimeout(Purchases.isConfigured(), "isConfigured");
  if (!isConfigured)
    await withStoreTimeout(Purchases.configure({ apiKey: config.api_key, appUserID: userId }), "configure");
  await withStoreTimeout(purchasesFor(userId), "logIn");
  // Wrapped on purpose: the plugin is a Capacitor proxy that answers to any property, `then` included. Returned
  // directly from an async function, `await` treats it as a promise and waits for a native `then` that does not
  // exist (2.1(b) rejection of 1.1.0: the plans never loaded).
  return { purchases: Purchases };
}

async function initializeNativePurchases(userId: string): Promise<NativeConfig> {
  const config = await withStoreTimeout(readNativeConfig(), "config");
  if (!config.available) return config;
  await openNativePurchases(userId, config);
  return config;
}

/** Why the offer did not appear; goes to the app log (Xcode/Logcat) for review and QA. */
export type NativeOffersReason =
  | `timeout:${string}`
  | "no_offering"
  | "no_product"
  | "product_mismatch"
  | "period_mismatch"
  | "intro_offer"
  | "android_plan"
  | "error";

function offersUnavailable(reason: NativeOffersReason, failed: boolean) {
  console.warn("native_offers_unavailable", reason);
  return { available: !failed, offers: null, failed, reason };
}

/** `failed`: the store or RevenueCat did not respond as expected (or exceeded the deadline); worth retrying. */
export async function loadNativeOffers(
  userId: string,
): Promise<{ available: boolean; offers: NativeOffers | null; failed?: boolean; reason?: NativeOffersReason }> {
  const platform = Capacitor.getPlatform();
  try {
    const config = await withStoreTimeout(readNativeConfig(), "config");
    if (!config.available) return { available: false, offers: null };
    const { purchases } = await openNativePurchases(userId, config);
    const offering = (await withStoreTimeout(purchases.getOfferings(), "getOfferings")).current;
    const monthly = offering?.monthly;
    const annual = offering?.annual;
    // A package present without a store product is a catalog failure: the same calm branch as purchase unavailable.
    if ((monthly && !monthly.product) || (annual && !annual.product)) return offersUnavailable("no_product", true);
    if (!monthly || !annual) return offersUnavailable("no_offering", false);
    if (
      monthly.product.identifier !== config.monthly_product_id ||
      annual.product.identifier !== config.annual_product_id
    )
      return offersUnavailable("product_mismatch", false);
    if (monthly.product.subscriptionPeriod !== "P1M" || annual.product.subscriptionPeriod !== "P1Y")
      return offersUnavailable("period_mismatch", false);
    if (monthly.product.introPrice || annual.product.introPrice) return offersUnavailable("intro_offer", false);
    if (
      platform === "android" &&
      [monthly, annual].some((pkg) => !pkg.product.defaultOption?.isBasePlan || !!pkg.product.defaultOption.freePhase)
    )
      return offersUnavailable("android_plan", false);
    const shape = (cycle: "monthly" | "annual", pkg: PurchasesPackage): NativePlanOffer => ({
      cycle,
      price: pkg.product.priceString,
      currency: pkg.product.currencyCode,
      productId: pkg.product.identifier,
      package: pkg,
    });
    return { available: true, offers: { monthly: shape("monthly", monthly), annual: shape("annual", annual) } };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return offersUnavailable(message.startsWith("timeout:") ? (message as NativeOffersReason) : "error", true);
  }
}

export async function purchaseNativeOffer(userId: string, offer: NativePlanOffer): Promise<NativePurchaseResult> {
  if (hasPendingNativePurchase(userId)) {
    // Before buying again, asks the store: with no active purchase, the pending state drops and the purchase
    // proceeds.
    const current = await syncNativePurchase(userId, true);
    if (current.active) return current;
    if (hasPendingNativePurchase(userId)) throw new Error("native_purchase_pending");
  }
  const { purchases } = await purchasesFor(userId);
  // The store may charge before the response arrives; any uncertain result requires verification/restoration.
  setPendingNativePurchase(userId, true);
  void recordProductMetric("checkout_start");
  try {
    await purchases.purchasePackage({ aPackage: offer.package });
  } catch (error) {
    if (definitelyNoPurchase(error)) setPendingNativePurchase(userId, false);
    throw error;
  }
  return syncNativePurchase(userId);
}

export async function restoreNativePurchases(userId: string): Promise<NativePurchaseResult> {
  if (!(await initializeNativePurchases(userId)).available) throw new Error("native_purchases_unavailable");
  const { purchases } = await purchasesFor(userId);
  const wasPending = hasPendingNativePurchase(userId);
  // A restoration can complete in the store even if the network response is lost.
  setPendingNativePurchase(userId, true);
  await purchases.restorePurchases();
  const result = await syncNativePurchase(userId, true);
  if (!result.active && !wasPending) setPendingNativePurchase(userId, false);
  return result;
}

/**
 * On account sign-out, the SDK stops speaking for it: without this, the next account on the device would remain
 * identified as the previous one until the next logIn. Never blocks logout.
 */
export async function logOutNativePurchases(userId: string | undefined): Promise<void> {
  if (userId) writePending(userId, null);
  if (!Capacitor.isNativePlatform()) return;
  const attempt = (async () => {
    const { Purchases } = await import("@revenuecat/purchases-capacitor");
    if (!(await Purchases.isConfigured()).isConfigured) return;
    await Purchases.logOut();
  })().catch(() => {
    /* Already anonymous or store unreachable: the server still owns access. */
  });
  await Promise.race([attempt, new Promise((resolve) => setTimeout(resolve, 3_000))]);
}

export type NativePurchaseFailure = "offline" | "declined" | "pending" | "unavailable" | "error";
/** Translates a purchase/restore/verification failure into the screen's calm notice. Canceling is not a failure. */
export function nativePurchaseFailure(userId: string, error: unknown): NativePurchaseFailure {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : null;
  // RevenueCat: 10 network error, 35 offline.
  if ((typeof navigator !== "undefined" && navigator.onLine === false) || code === "10" || code === "35")
    return "offline";
  if (error instanceof Error && error.message === "native_purchases_unavailable") return "unavailable";
  if (hasPendingNativePurchase(userId)) return "pending";
  // RevenueCat: 3 purchase not allowed, 4 invalid payment (card declined, purchases blocked).
  if (code === "3" || code === "4") return "declined";
  return "error";
}

export function nativePurchaseCanceled(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    (("userCancelled" in error && error.userCancelled === true) || ("code" in error && String(error.code) === "1"))
  );
}
