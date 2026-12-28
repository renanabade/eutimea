// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import en from "../src/i18n/locales/en/billing-flow.json";

const mocks = vi.hoisted(() => {
  const product = (identifier: string, subscriptionPeriod: string) => ({
    identifier,
    subscriptionPeriod,
    priceString: "$9.00",
    currencyCode: "USD",
    introPrice: null,
    defaultOption: { isBasePlan: true, freePhase: null },
  });
  const state = {
    configured: true,
    get: vi.fn(),
    post: vi.fn(),
    purchase: vi.fn(),
    restore: vi.fn(),
    customerInfo: vi.fn(),
    onSuccess: vi.fn(),
    Purchases: {} as Record<string, unknown>,
  };
  state.Purchases = {
    isConfigured: async () => ({ isConfigured: state.configured }),
    configure: async () => {
      state.configured = true;
    },
    getAppUserID: async () => ({ appUserID: "user-one" }),
    getOfferings: async () => ({
      current: {
        monthly: { product: product("play.monthly", "P1M") },
        annual: { product: product("play.annual", "P1Y") },
      },
    }),
    purchasePackage: (input: unknown) => state.purchase(input),
    restorePurchases: () => state.restore(),
    getCustomerInfo: () => state.customerInfo(),
  };
  return state;
});
// registerPlugin also covers the plugin's real entry, which the lazy import can reach under happy-dom.
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
  registerPlugin: () => mocks.Purchases,
}));
vi.mock("@/lib/api", () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ data: { id: "user-one" } }) }));
vi.mock("@/lib/assistant", () => ({ useBillingStatus: () => ({ isLoading: false, data: { entitlement: false } }) }));
vi.mock("@/lib/productMetrics", () => ({
  usePaywallView: () => undefined,
  recordProductMetric: async () => undefined,
}));
vi.mock("../src/features/onboarding/journeyMetrics", () => ({ recordOnboardingJourney: async () => undefined }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: async () => undefined }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" } }) }));
vi.mock("@revenuecat/purchases-capacitor", () => ({ Purchases: mocks.Purchases }));

import { NativePremiumCheckout } from "../src/features/onboarding/NativePremiumCheckout";
import { syncNativePurchase } from "../src/lib/nativePurchases";
const config = {
  available: true,
  api_key: "goog_public",
  monthly_product_id: "play.monthly",
  annual_product_id: "play.annual",
};
const inactive = { active: false, expires_at: null, store: null };
const storage = new Map<string, string>();
let online = true;
let container: HTMLDivElement, root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  storage.clear();
  online = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  });
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
  mocks.configured = true;
  mocks.get.mockResolvedValue(config);
  mocks.post.mockResolvedValue({ active: true, expires_at: null, store: "play_store" });
  mocks.customerInfo.mockResolvedValue({ customerInfo: { entitlements: { active: {} } } });
  await syncNativePurchase("user-one");
  mocks.post.mockReset();
  mocks.post.mockResolvedValue(inactive);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  // The first lazy import of the plugin can take a while on a cold worker.
  for (let round = 0; round < 500 && (round < 5 || container.textContent?.includes(en.loading)); round++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, round < 5 ? 0 : 10));
    });
}
async function render() {
  await act(async () => root.render(createElement(NativePremiumCheckout, { onSuccess: mocks.onSuccess })));
  await settle();
}
const buttons = () => [...container.querySelectorAll("button")].map((button) => button.textContent);
const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
const statuses = () => [...container.querySelectorAll('[role="status"]')].map((item) => item.textContent);
async function tap(label: string) {
  await act(async () => button(label).click());
  await settle();
}
const markPending = () =>
  storage.set("eutimea:native-purchase-pending:user-one", JSON.stringify({ since: Date.now() }));

it("keeps Subscribe and Restore with an unconfirmed purchase while the store cannot answer", async () => {
  markPending();
  mocks.customerInfo.mockRejectedValue(new Error("store down"));
  await render();
  expect(buttons()).toEqual(expect.arrayContaining([en.subscribe, en.restore, en.checkPurchase]));
  expect(statuses()).toContain(en.pending);
  expect(container.querySelector("fieldset")!.disabled).toBe(false);
  expect(mocks.purchase).not.toHaveBeenCalled();
});

it("drops the pending state on reopening when RevenueCat has no purchase", async () => {
  markPending();
  await render();
  expect(buttons()).not.toContain(en.checkPurchase);
  expect(statuses()).not.toContain(en.pending);
  expect(storage.size).toBe(0);
});

it("suggests Restore after the pending timeout", async () => {
  storage.set("eutimea:native-purchase-pending:user-one", JSON.stringify({ since: Date.now() - 31 * 60_000 }));
  await render();
  expect(statuses()).toContain(en.pendingExpired);
  expect(buttons()).toEqual(expect.arrayContaining([en.subscribe, en.restore]));
});

it("keeps the plans, Retry and Restore visible when in-app purchase is unavailable", async () => {
  mocks.get.mockResolvedValue({ available: false });
  await render();
  expect(statuses()).toEqual([en.unavailable]);
  expect(buttons()).toEqual([en.retry, en.restore]);
  expect(container.textContent).toContain(en.monthly);
  expect(container.textContent).toContain(en.annual);
  expect(container.textContent).toContain(en.terms);
  await tap(en.restore);
  expect(statuses()).toEqual([en.unavailable]);
  expect(mocks.restore).not.toHaveBeenCalled();
});

it("shows the offline message with retry and loads the offers once back online", async () => {
  online = false;
  mocks.get.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await render();
  expect(statuses()).toEqual([en.offline]);
  expect(buttons()).toEqual([en.retry, en.restore]);
  online = true;
  await tap(en.retry);
  expect(buttons()).toEqual(expect.arrayContaining([en.subscribe, en.restore]));
});

it("offers retry after a store failure and a calm message for a declined payment", async () => {
  await render();
  mocks.configured = false;
  await tap(en.subscribe);
  expect(statuses()).toContain(en.error);
  mocks.configured = true;
  mocks.purchase.mockRejectedValueOnce({ code: "3", message: "not allowed" });
  await tap(en.retry);
  expect(statuses()).toContain(en.declined);
  expect(buttons()).toEqual(expect.arrayContaining([en.subscribe, en.restore]));
  mocks.post.mockResolvedValue({ active: true, expires_at: null, store: "play_store" });
  await tap(en.subscribe);
  expect(mocks.onSuccess).toHaveBeenCalledOnce();
});

it("shows no error when the store sheet is canceled", async () => {
  await render();
  mocks.purchase.mockRejectedValueOnce({ code: "1", userCancelled: true });
  await tap(en.subscribe);
  expect(statuses()).toEqual([]);
  expect(buttons()).toEqual(expect.arrayContaining([en.subscribe, en.restore]));
});
