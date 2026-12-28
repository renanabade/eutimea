import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  configured: false,
  offering: null as unknown,
  configure: vi.fn(),
  getOfferings: vi.fn(),
  purchase: vi.fn(),
  restore: vi.fn(),
  customerInfo: vi.fn(),
  logOut: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" } }));
vi.mock("@/lib/api", () => ({ api: { get: mocks.get, post: mocks.post } }));
// Like Capacitor's plugin proxy: any unknown property, `then` included, is a native method. Awaiting
// the plugin itself (returning it from an async function) therefore never settles on a device.
const capacitorProxy = <T extends object>(methods: T): T =>
  new Proxy(methods, {
    get: (target, prop) => (prop in target ? target[prop as keyof T] : () => new Promise(() => {})),
  });
vi.mock("@revenuecat/purchases-capacitor", () => ({
  Purchases: capacitorProxy({
    isConfigured: async () => ({ isConfigured: mocks.configured }),
    configure: async (input: unknown) => {
      await mocks.configure(input);
      mocks.configured = true;
    },
    getAppUserID: async () => ({ appUserID: "user-one" }),
    getOfferings: () => mocks.getOfferings(),
    purchasePackage: mocks.purchase,
    restorePurchases: mocks.restore,
    getCustomerInfo: mocks.customerInfo,
    logOut: mocks.logOut,
  }),
}));

import {
  NATIVE_PURCHASE_PENDING_TIMEOUT_MS,
  expireNativePurchasePending,
  hasPendingNativePurchase,
  loadNativeOffers,
  logOutNativePurchases,
  nativePurchaseFailure,
  purchaseNativeOffer,
  restoreNativePurchases,
  syncNativePurchase,
} from "../src/lib/nativePurchases";

const product = (id: string, period: string) => ({
  identifier: id,
  subscriptionPeriod: period,
  priceString: "$9.00",
  currencyCode: "USD",
  introPrice: null,
  defaultOption: null,
});
const values = new Map<string, string>();
const inactive = { active: false, expires_at: null, store: null };
beforeEach(async () => {
  vi.clearAllMocks();
  values.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
  mocks.configured = false;
  mocks.offering = {
    monthly: { product: product("ios.monthly", "P1M") },
    annual: { product: product("ios.annual", "P1Y") },
  };
  mocks.getOfferings.mockImplementation(async () => ({ current: mocks.offering }));
  mocks.get.mockResolvedValue({
    available: true,
    api_key: "appl_public",
    monthly_product_id: "ios.monthly",
    annual_product_id: "ios.annual",
  });
  mocks.post.mockResolvedValue({ active: true, expires_at: "2026-10-01T00:00:00Z", store: "app_store" });
  mocks.customerInfo.mockResolvedValue({ customerInfo: { entitlements: { active: {} } } });
  // The marker also lives in memory: an active server answer clears what a previous test left.
  await syncNativePurchase("user-one");
  mocks.post.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps an uncertain store purchase pending across retries until server verification succeeds", async () => {
  const offer = (await loadNativeOffers("user-one")).offers!.monthly;
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  await expect(purchaseNativeOffer("user-one", offer)).rejects.toThrow("offline");
  expect(hasPendingNativePurchase("user-one")).toBe(true);
  mocks.post.mockResolvedValueOnce(inactive);
  mocks.customerInfo.mockRejectedValueOnce(new Error("store down"));
  await expect(purchaseNativeOffer("user-one", offer)).rejects.toThrow("native_purchase_pending");
  expect(mocks.purchase).toHaveBeenCalledOnce();
  await expect(syncNativePurchase("user-one")).resolves.toMatchObject({ active: true });
  expect(hasPendingNativePurchase("user-one")).toBe(false);
});

it("keeps failed restoration pending for a later server check", async () => {
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  await expect(restoreNativePurchases("user-one")).rejects.toThrow("offline");
  expect(hasPendingNativePurchase("user-one")).toBe(true);
  mocks.post.mockResolvedValueOnce({ active: false, expires_at: null, store: null });
  await syncNativePurchase("user-one");
  expect(hasPendingNativePurchase("user-one")).toBe(true);
  await syncNativePurchase("user-one", true);
  expect(hasPendingNativePurchase("user-one")).toBe(false);
});

it("clears a definitive unavailable-product error and retains protection when storage is blocked", async () => {
  const offer = (await loadNativeOffers("user-one")).offers!.monthly;
  mocks.purchase.mockRejectedValueOnce({ code: "5", message: "unavailable" });
  await expect(purchaseNativeOffer("user-one", offer)).rejects.toMatchObject({ code: "5" });
  expect(hasPendingNativePurchase("user-one")).toBe(false);
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  });
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  await expect(purchaseNativeOffer("user-one", offer)).rejects.toThrow("offline");
  expect(hasPendingNativePurchase("user-one")).toBe(true);
  await syncNativePurchase("user-one");
  expect(hasPendingNativePurchase("user-one")).toBe(false);
});

it("uses store packages and waits for server verification after purchase", async () => {
  const loaded = await loadNativeOffers("user-one");
  expect(loaded.available).toBe(true);
  expect(loaded.offers?.monthly.price).toBe("$9.00");
  expect(mocks.configure).toHaveBeenCalledWith({ apiKey: "appl_public", appUserID: "user-one" });
  expect(await purchaseNativeOffer("user-one", loaded.offers!.monthly)).toMatchObject({ active: true });
  expect(mocks.purchase).toHaveBeenCalledWith({ aPackage: loaded.offers!.monthly.package });
  expect(mocks.post).toHaveBeenCalledWith("/native-purchases/sync", {});
});

it("keeps restore available when the store resolves an empty offering", async () => {
  mocks.offering = null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await loadNativeOffers("user-one")).toEqual({
    available: true,
    offers: null,
    failed: false,
    reason: "no_offering",
  });
  expect(await restoreNativePurchases("user-one")).toMatchObject({ active: true });
  expect(mocks.restore).toHaveBeenCalledOnce();
  expect(mocks.post).toHaveBeenCalledWith("/native-purchases/sync", {});
});

it("hides offers when the store catalog fails to load", async () => {
  mocks.getOfferings.mockRejectedValueOnce(Object.assign(new Error("configuration"), { code: "23" }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await loadNativeOffers("user-one")).toEqual({ available: false, offers: null, failed: true, reason: "error" });
});

it("hides offers when a package arrives without a store product", async () => {
  mocks.offering = { monthly: { product: null }, annual: { product: product("ios.annual", "P1Y") } };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await loadNativeOffers("user-one")).toEqual({
    available: false,
    offers: null,
    failed: true,
    reason: "no_product",
  });
});

it("turns a failed config request into a retryable failure", async () => {
  mocks.get.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await loadNativeOffers("user-one")).toEqual({ available: false, offers: null, failed: true, reason: "error" });
});

it("does not present an undisclosed introductory price as the regular monthly charge", async () => {
  mocks.offering = {
    monthly: { product: { ...product("ios.monthly", "P1M"), introPrice: { price: 0 } } },
    annual: { product: product("ios.annual", "P1Y") },
  };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await loadNativeOffers("user-one")).toEqual({
    available: true,
    offers: null,
    failed: false,
    reason: "intro_offer",
  });
});

it("reads the legacy pending marker as starting now and drops it after the timeout", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
  values.set("eutimea:native-purchase-pending:user-one", "1");
  expect(hasPendingNativePurchase("user-one")).toBe(true);
  expect(JSON.parse(values.get("eutimea:native-purchase-pending:user-one")!)).toEqual({ since: Date.now() });
  vi.setSystemTime(Date.now() + NATIVE_PURCHASE_PENDING_TIMEOUT_MS - 1);
  expect(expireNativePurchasePending("user-one")).toBe(false);
  vi.setSystemTime(Date.now() + 1);
  expect(expireNativePurchasePending("user-one")).toBe(true);
  expect(hasPendingNativePurchase("user-one")).toBe(false);
  expect(values.has("eutimea:native-purchase-pending:user-one")).toBe(false);
});

it("clears the marker on reopening when RevenueCat has no active purchase, and keeps it when RevenueCat is down", async () => {
  values.set("eutimea:native-purchase-pending:user-one", JSON.stringify({ since: Date.now() }));
  mocks.configured = true;
  mocks.post.mockResolvedValue(inactive);
  mocks.customerInfo.mockRejectedValueOnce(new Error("store down"));
  await syncNativePurchase("user-one", true);
  expect(hasPendingNativePurchase("user-one")).toBe(true);
  await syncNativePurchase("user-one", true);
  expect(hasPendingNativePurchase("user-one")).toBe(false);
});

it("lets a pending purchase buy again once RevenueCat confirms there is no active purchase", async () => {
  const offer = (await loadNativeOffers("user-one")).offers!.monthly;
  values.set("eutimea:native-purchase-pending:user-one", JSON.stringify({ since: Date.now() }));
  mocks.post.mockResolvedValueOnce(inactive);
  expect(await purchaseNativeOffer("user-one", offer)).toMatchObject({ active: true });
  expect(mocks.purchase).toHaveBeenCalledOnce();
  expect(hasPendingNativePurchase("user-one")).toBe(false);
});

it("restore clears the marker when RevenueCat finds no purchase", async () => {
  values.set("eutimea:native-purchase-pending:user-one", JSON.stringify({ since: Date.now() }));
  mocks.post.mockResolvedValue(inactive);
  expect(await restoreNativePurchases("user-one")).toMatchObject({ active: false });
  expect(hasPendingNativePurchase("user-one")).toBe(false);
});

it("restore reports a server-side unavailable store instead of failing silently", async () => {
  mocks.get.mockResolvedValueOnce({ available: false });
  const error = await restoreNativePurchases("user-one").catch((reason: unknown) => reason);
  expect(nativePurchaseFailure("user-one", error)).toBe("unavailable");
  expect(mocks.restore).not.toHaveBeenCalled();
});

it("tells a declined payment and a lost connection apart from an unknown failure", async () => {
  const offer = (await loadNativeOffers("user-one")).offers!.monthly;
  mocks.purchase.mockRejectedValueOnce({ code: "3", message: "not allowed" });
  const declined = await purchaseNativeOffer("user-one", offer).catch((reason: unknown) => reason);
  expect(hasPendingNativePurchase("user-one")).toBe(false);
  expect(nativePurchaseFailure("user-one", declined)).toBe("declined");
  expect(nativePurchaseFailure("user-one", { code: "35" })).toBe("offline");
  vi.stubGlobal("navigator", { onLine: false });
  expect(nativePurchaseFailure("user-one", new TypeError("Failed to fetch"))).toBe("offline");
  vi.stubGlobal("navigator", { onLine: true });
  expect(nativePurchaseFailure("user-one", new Error("boom"))).toBe("error");
});

it("logging out detaches the store identity and the departing account's pending mark, even when the SDK fails", async () => {
  values.set("eutimea:native-purchase-pending:user-one", JSON.stringify({ since: Date.now() }));
  await logOutNativePurchases("user-one");
  expect(hasPendingNativePurchase("user-one")).toBe(false);
  expect(mocks.logOut).not.toHaveBeenCalled();
  mocks.configured = true;
  mocks.logOut.mockRejectedValueOnce({ code: "22", message: "anonymous" });
  await expect(logOutNativePurchases("user-one")).resolves.toBeUndefined();
  expect(mocks.logOut).toHaveBeenCalledOnce();
});

it("a store that never answers ends in a retryable failure, never an endless loading (#144)", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.getOfferings.mockImplementation(() => new Promise(() => {}));
  const pending = loadNativeOffers("user-one");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await pending).toEqual({ available: false, offers: null, failed: true, reason: "timeout:getOfferings" });

  mocks.get.mockImplementation(() => new Promise(() => {}));
  const config = loadNativeOffers("user-one");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await config).toMatchObject({ failed: true, reason: "timeout:config" });
});

it("says why the plans are hidden when the store answers with something else", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.offering = {
    monthly: { product: { ...product("ios.monthly", "P1M"), introPrice: { price: 0 } } },
    annual: { product: product("ios.annual", "P1Y") },
  };
  expect(await loadNativeOffers("user-one")).toMatchObject({ offers: null, failed: false, reason: "intro_offer" });
  mocks.offering = { monthly: { product: null }, annual: { product: product("ios.annual", "P1Y") } };
  expect(await loadNativeOffers("user-one")).toMatchObject({ offers: null, failed: true, reason: "no_product" });
});

it("loads both plans and restores through the plugin proxy, also when the SDK was already configured", async () => {
  for (const configured of [false, true]) {
    mocks.configured = configured;
    const loaded = await loadNativeOffers("user-one");
    expect(loaded.available).toBe(true);
    expect([loaded.offers!.monthly.productId, loaded.offers!.annual.productId]).toEqual(["ios.monthly", "ios.annual"]);
    mocks.restore.mockResolvedValueOnce({ customerInfo: { entitlements: { active: {} } } });
    await expect(restoreNativePurchases("user-one")).resolves.toMatchObject({ active: true });
    expect(mocks.restore).toHaveBeenCalled();
  }
  expect(mocks.configure).toHaveBeenCalledOnce();
});
