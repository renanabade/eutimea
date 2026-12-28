// src/lib/store.ts: small global UI state (Zustand). NEVER "done" state here: completion mirrors the server by key
// (CONTRACTS §1). This only holds preferences/chrome.

import { create } from "zustand";
import type { ColorMode, Locale } from "@shared/types";
import { applyTheme, normalizeTheme } from "@/theme/applyTheme";
import i18n, { APP_LOCALES, appliedLocale, bootLocale, detectLocale, i18nReady, loadLocale } from "@/i18n";

/**
 * Local key of the lost theme notice. It lives here, next to the other `eut:*`, and not in the guard: the guard
 * imports the store, and the reverse would create a cycle.
 */
export const THEME_LOST_KEY = "eut:theme_lost";

const readThemeLost = (): string | null => {
  try {
    return localStorage.getItem(THEME_LOST_KEY);
  } catch {
    return null;
  }
};

interface UIState {
  theme: string;
  colorMode: ColorMode;
  /**
   * APPLIED language: the catalog is loaded and the interface already speaks it. It is what the selector shows,
   * what goes to `eut:locale` and what `<html lang>` reflects.
   */
  locale: Locale;
  /** Requested language whose catalog is still arriving (null = nothing in progress). */
  pendingLocale: Locale | null;
  /** Requested language whose catalog did not load (503, offline). The interface stays in `locale`. */
  localeError: Locale | null;
  activeCategoryId: string | null;
  /**
   * The Assistant is a layer over the app (popup on desktop, full screen on mobile), not a route: opening it does
   * not change the URL or take the person from where they are.
   */
  assistantOpen: boolean;
  /** Global search (Ctrl/⌘K): a layer over the app, like the Assistant; does not change the route. */
  searchOpen: boolean;
  /** Opens the subscription choice without forcing the person to spend the free uses first. */
  assistantCheckoutOpen: boolean;
  /**
   * The person has just returned from Stripe Checkout. The webhook that unlocks the plan is asynchronous and
   * usually arrives AFTER the redirect: without this mark, whoever paid reopened the app on the same "subscribe"
   * screen and concluded the payment failed. While it holds, the screen waits.
   */
  assistantCheckoutReturn: boolean;
  /** The Assistant is generating a response now: the ring in the bar/nav breathes deeper. */
  assistantWorking: boolean;
  /**
   * Conversations with an Assistant run in progress that the app follows even with the panel closed, to notify when
   * it finishes. Only ids (sessionStorage), never text.
   */
  assistantWatch: string[];
  /** Something finished or awaits the person while they were on another screen: dot on the icon. */
  assistantAttention: boolean;
  /**
   * Which Premium theme the account has just lost (end of plan), or null. It lives HERE, not in a `useState` in
   * Settings, because the writer is the theme guard, which only decides after `useAuth` and `usePremium` respond,
   * that is, always after the first render of any screen. Seeded once, the notice never showed on the visit that
   * matters.
   */
  themeLost: string | null;
  setTheme: (theme: string) => void;
  setColorMode: (mode: ColorMode) => void;
  /** Requests a language; resolves true only when it was applied and saved on this device. */
  setLocale: (locale: Locale) => Promise<boolean>;
  /** Retries the language that failed, without going through another language. */
  retryLocale: () => Promise<boolean>;
  dismissLocaleError: () => void;
  setActiveCategory: (id: string | null) => void;
  openAssistant: (mode?: "chat" | "upgrade" | "checkout-return") => void;
  clearAssistantCheckoutReturn: () => void;
  closeAssistant: () => void;
  toggleAssistant: () => void;
  setSearchOpen: (open: boolean) => void;
  setAssistantWorking: (working: boolean) => void;
  watchAssistantConversation: (id: string) => void;
  unwatchAssistantConversation: (id: string) => void;
  setAssistantAttention: (attention: boolean) => void;
  setThemeLost: (theme: string | null) => void;
}

const LOCALE_KEY = "eut:locale";
const isLocale = (value: string | null | undefined): value is Locale =>
  !!value && (APP_LOCALES as readonly string[]).includes(value);
function persistLocale(locale: Locale) {
  try {
    localStorage.setItem(LOCALE_KEY, locale);
  } catch {
    /* no storage: applies only on this page */
  }
}
/**
 * Only the most recent choice may touch the language state: a slow response from an old request does not roll back
 * the screen, the selector or `eut:locale`.
 */
let localeRequest = 0;

const ASSISTANT_WATCH_KEY = "eut:assistant:watch";
function readAssistantWatch(): string[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(ASSISTANT_WATCH_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
}
function writeAssistantWatch(ids: string[]) {
  try {
    sessionStorage.setItem(ASSISTANT_WATCH_KEY, JSON.stringify(ids));
  } catch {
    /* no storage: applies only on this page */
  }
}

export const useUIStore = create<UIState>((set, get) => ({
  theme: normalizeTheme(localStorage.getItem("eut:theme")),
  colorMode: (localStorage.getItem("eut:color_mode") as ColorMode) ?? "auto",
  // same source as i18n (saved choice > browser/system > English): prevents the selector from highlighting
  // "Português" in an English browser while the UI is already in English (inconsistency of #89). The i18n boot
  // corrects it to the language actually applied (see the end of the file).
  locale: (localStorage.getItem(LOCALE_KEY) as Locale) ?? detectLocale(),
  pendingLocale: null,
  localeError: null,
  activeCategoryId: null,
  assistantOpen: false,
  searchOpen: false,
  assistantCheckoutOpen: false,
  assistantCheckoutReturn: false,
  assistantWorking: false,
  assistantWatch: readAssistantWatch(),
  assistantAttention: false,
  themeLost: readThemeLost(),

  setTheme: (theme) => {
    applyTheme(theme, get().colorMode);
    set({ theme });
  },
  setColorMode: (colorMode) => {
    applyTheme(get().theme, colorMode);
    set({ colorMode });
  },
  setLocale: async (locale) => {
    const request = ++localeRequest;
    const latest = () => request === localeRequest;
    if (locale === get().locale && appliedLocale() === locale) {
      persistLocale(locale);
      set({ pendingLocale: null, localeError: null });
      return true;
    }
    // Pending, without faking the switch: selector, `eut:locale` and `<html lang>` stay on the current language.
    set({ pendingLocale: locale, localeError: null });
    try {
      await loadLocale(locale);
    } catch {
      if (latest()) set({ pendingLocale: null, localeError: locale });
      return false;
    }
    if (!latest()) return false;
    await i18n.changeLanguage(locale); // switches the UI chrome at runtime
    const applied = appliedLocale() === locale;
    // If another request arrived while this one was applying, the screen is already in this language: the state
    // follows what is applied, but pending/error belong to the newer request.
    if (applied) {
      persistLocale(locale);
      set({ locale });
    }
    if (!latest()) return false;
    set(applied ? { pendingLocale: null, localeError: null } : { pendingLocale: null, localeError: locale });
    return applied;
  },
  retryLocale: () => {
    const failed = get().localeError;
    return failed ? get().setLocale(failed) : Promise.resolve(false);
  },
  dismissLocaleError: () => set({ localeError: null }),
  setActiveCategory: (activeCategoryId) => set({ activeCategoryId }),
  openAssistant: (mode = "chat") =>
    set({
      assistantOpen: true,
      assistantAttention: false,
      assistantCheckoutOpen: mode === "upgrade",
      assistantCheckoutReturn: mode === "checkout-return",
    }),
  clearAssistantCheckoutReturn: () => set({ assistantCheckoutReturn: false }),
  closeAssistant: () => set({ assistantOpen: false, assistantCheckoutOpen: false, assistantCheckoutReturn: false }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  toggleAssistant: () =>
    set((state) => ({
      assistantOpen: !state.assistantOpen,
      assistantCheckoutOpen: false,
      assistantCheckoutReturn: false,
      ...(!state.assistantOpen ? { assistantAttention: false } : {}),
    })),
  setAssistantWorking: (assistantWorking) => set({ assistantWorking }),
  watchAssistantConversation: (id) => {
    const assistantWatch = [...new Set([...get().assistantWatch, id])];
    writeAssistantWatch(assistantWatch);
    set({ assistantWatch });
  },
  unwatchAssistantConversation: (id) => {
    const assistantWatch = get().assistantWatch.filter((x) => x !== id);
    writeAssistantWatch(assistantWatch);
    set({ assistantWatch });
  },
  setAssistantAttention: (assistantAttention) => set({ assistantAttention }),
  setThemeLost: (themeLost) => {
    // localStorage is durability (the notice survives a reload), not the source the screen reads.
    try {
      if (themeLost) localStorage.setItem(THEME_LOST_KEY, themeLost);
      else localStorage.removeItem(THEME_LOST_KEY);
    } catch {
      /* no storage: the notice applies only in this session, which is enough */
    }
    set({ themeLost });
  },
}));

// Boot: the store now reflects the language i18n managed to apply. If the requested catalog (landing route, saved
// choice or device) did not load, the interface opens in English and the failure stays visible for retrying.
// Nothing is saved here: the /pt, /en, /es route only displays the landing.
void i18nReady.then(() => {
  if (localeRequest !== 0) return; // the person already chose something after boot
  const wanted = bootLocale.toLowerCase().split("-")[0];
  const locale = appliedLocale();
  useUIStore.setState({
    locale,
    pendingLocale: null,
    localeError: isLocale(wanted) && wanted !== locale ? wanted : null,
  });
});

// 2026-09-03 · DENSITY AND TYPOGRAPHIC VOICE LEFT. They were device preferences nobody asked for that doubled the
// visual surface to maintain. Hiding the selector would not be enough: whoever had already chosen would be stuck in
// an appearance with no control. The old keys are deleted once, here; after that there is nothing to normalize,
// because there is nothing left to read.
for (const morta of ["eut:density", "eut:font"]) {
  try {
    localStorage.removeItem(morta);
  } catch {
    /* no storage: nothing to clear */
  }
}
