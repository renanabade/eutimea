// src/i18n/index.ts: react-i18next. ONLY the UI chrome goes through here. HARD BOUNDARY (CONTRACTS §8): no value
// typed by the user goes into t(). Initial language: saved choice > browser/system detection > ENGLISH (default for
// unrecognized).

import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import enCommon from "./locales/en/common.json";
import { fetchLocaleJson } from "./fetchLocale";

export const APP_LOCALES = ["pt", "en", "es", "fr", "it", "de"] as const;
export type AppLocale = (typeof APP_LOCALES)[number];

// English is the immediate fallback. Static JSON assets are precached by the SW;
// fetch can retry a failed request in the same page, unlike a failed module import.
const dictionaries = {
  pt: new URL("./locales/pt/common.json", import.meta.url).href,
  es: new URL("./locales/es/common.json", import.meta.url).href,
  fr: new URL("./locales/fr/common.json", import.meta.url).href,
  it: new URL("./locales/it/common.json", import.meta.url).href,
  de: new URL("./locales/de/common.json", import.meta.url).href,
};
// Feature dictionaries share the common namespace. English ships in the bundle like enCommon; the
// other languages are fetched with their common.json (static assets, precached by the SW) instead
// of putting all six languages in the initial bundle.
const englishFeatures = Object.values(
  import.meta.glob<Record<string, string>>("./locales/en/{onboarding,statistics,notifications,reading}.json", {
    eager: true,
    import: "default",
  }),
);
const featureUrls = import.meta.glob<string>("./locales/*/{onboarding,statistics,notifications,reading}.json", {
  eager: true,
  query: "?url",
  import: "default",
});
async function fetchJson(url: string): Promise<Record<string, string>> {
  // Vite inlines small files as data: URLs, and the CSP (connect-src 'self') blocks fetching them. The content is
  // already in the URL: decode directly.
  if (url.startsWith("data:")) {
    const [meta, payload = ""] = url.slice(5).split(",", 2);
    const bytes = meta!.endsWith(";base64")
      ? Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(payload));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  // Short deadline and a new attempt straight to the network: a stuck service worker no longer leaves the screen
  // blank for 15 s nor drops the opening to English on the first transient failure.
  return fetchLocaleJson(url);
}
async function loadDictionary(locale: keyof typeof dictionaries): Promise<Record<string, string>> {
  const features = Object.entries(featureUrls)
    .filter(([path]) => path.startsWith(`./locales/${locale}/`))
    .map(([, url]) => url);
  const [main, ...rest] = await Promise.all([dictionaries[locale], ...features].map(fetchJson));
  return common(locale, main!, rest);
}
const common = (locale: AppLocale, dictionary: Record<string, string>, features: Record<string, string>[]) =>
  withZeroForms(locale, Object.assign({}, dictionary, ...features));

/**
 * In pt CLDR puts 0 in "one" ("0 conclusão"); in Portuguese one says "0 conclusões". i18next looks for `_zero` when
 * count is 0, so zero inherits the `_other` form where there is no `_zero`.
 */
function withZeroForms(locale: AppLocale, entries: Record<string, string>): Record<string, string> {
  if (locale !== "pt") return entries;
  for (const key of Object.keys(entries)) {
    if (!key.endsWith("_one")) continue;
    const base = key.slice(0, -"_one".length);
    const other = entries[`${base}_other`];
    if (other !== undefined && entries[`${base}_zero`] === undefined) entries[`${base}_zero`] = other;
  }
  return entries;
}

/** Detects the language from the browser/system language; if unrecognized, ENGLISH (reach strategy). */
export function detectLocale(): AppLocale {
  try {
    const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
    for (const l of langs) {
      const base = (l || "").toLowerCase().split("-")[0];
      if ((APP_LOCALES as readonly string[]).includes(base)) return base as AppLocale;
    }
  } catch {
    /* environment without navigator */
  }
  return "en";
}

const stored = (() => {
  try {
    return localStorage.getItem("eut:locale");
  } catch {
    return null;
  }
})();

const initializedEnglish = i18n.use(initReactI18next).init({
  resources: {
    en: { common: common("en", enCommon, englishFeatures) },
  },
  supportedLngs: [...APP_LOCALES],
  load: "languageOnly",
  ns: ["common"],
  lng: "en",
  fallbackLng: "en",
  defaultNS: "common",
  interpolation: { escapeValue: false },
});

/**
 * In-flight catalogs, one per language: two choices of the same language share the request, and a failure leaves
 * the map so the next attempt fetches again (nothing failed stays cached).
 */
const inflight = new Map<string, Promise<void>>();

/**
 * Ensures the language catalog is in memory. Rejects if the fetch fails (503, offline, timeout); an unknown or
 * already loaded language resolves immediately. Does not switch the interface language.
 */
export function loadLocale(language: string): Promise<void> {
  const base = language.toLowerCase().split("-")[0]!;
  if (!Object.hasOwn(dictionaries, base)) return Promise.resolve();
  const locale = base as keyof typeof dictionaries;
  if (i18n.hasResourceBundle(locale, "common")) return Promise.resolve();
  const running = inflight.get(locale);
  if (running) return running;
  const request = initializedEnglish
    .then(() => loadDictionary(locale))
    .then((bundle) => {
      i18n.addResourceBundle(locale, "common", bundle);
    })
    .finally(() => {
      inflight.delete(locale);
    });
  inflight.set(locale, request);
  return request;
}

/** Language actually applied to the interface (catalog loaded), not the last requested one. */
export function appliedLocale(): AppLocale {
  const base = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().split("-")[0];
  return (APP_LOCALES as readonly string[]).includes(base!) ? (base as AppLocale) : "en";
}

// Loading is asynchronous: an old choice cannot overwrite a newer one when its catalog arrives last. If the catalog
// fails, the interface stays in the current readable language (does not switch to a language without text, which
// would fall back to English pretending to be another).
const changeLanguage = i18n.changeLanguage.bind(i18n);
let languageRequest = 0;
i18n.changeLanguage = async (language, callback) => {
  const request = ++languageRequest;
  // Wait only for English initialization, not i18nReady (which calls this method).
  await initializedEnglish;
  let loadError: unknown = null;
  if (language) {
    try {
      await loadLocale(language);
    } catch (error) {
      loadError = error;
    }
  }
  if (loadError || request !== languageRequest) {
    const t = i18n.t.bind(i18n);
    callback?.(loadError, t);
    return t;
  }
  return changeLanguage(language, callback);
};

// <html lang> follows the chrome language (a11y/screen readers; index.html is born with a fixed "pt").
const syncHtmlLang = () => {
  try {
    document.documentElement.lang = i18n.resolvedLanguage ?? "en";
  } catch {
    /* environment without DOM (tests) */
  }
};
i18n.on("languageChanged", syncHtmlLang);

/**
 * Tab title per public page (#89). The Worker already serves the title in pt in the HTML (search engines); here it
 * follows the active language and changes along with the selector, without reloading. The app screens keep the home
 * title, as in the static HTML.
 */
const PAGE_TITLES: Readonly<Record<string, string>> = {
  "/privacy": "privacy",
  "/terms": "terms",
  "/changelog": "changelog",
  "/support": "support",
  "/app": "app",
  "/login": "login",
  "/signup": "signup",
};
export const documentTitleKey = (path: string) =>
  `meta.title.${PAGE_TITLES[path.length > 1 ? path.replace(/\/$/, "") : path] ?? "home"}`;
/** Also called by the router: inside the app, navigation fires no `popstate`. */
export const syncDocumentTitle = () => {
  try {
    if (!i18n.exists(documentTitleKey("/"))) return; // language still loading
    document.title = i18n.t(documentTitleKey(window.location.pathname));
  } catch {
    /* environment without DOM (tests) */
  }
};
i18n.on("languageChanged", syncDocumentTitle);
try {
  window.addEventListener("popstate", syncDocumentTitle);
} catch {
  /* environment without DOM (tests) */
}
/**
 * /pt, /en and /es open the landing page in that language, above the stored choice (it is the address that was
 * requested).
 */
export const LANDING_LOCALE_PATHS: Readonly<Record<string, AppLocale>> = { "/pt": "pt", "/en": "en", "/es": "es" };
const pathLocale = (() => {
  try {
    return LANDING_LOCALE_PATHS[window.location.pathname.replace(/\/$/, "")] ?? null;
  } catch {
    return null;
  }
})();
/**
 * Language requested at boot (landing route > saved choice > device). If its catalog does not load, the interface
 * opens in English and the store exposes the failure for a new attempt.
 */
export const bootLocale = (pathLocale ?? stored ?? detectLocale()) as string;
export const isLandingLocalePath = pathLocale !== null;
export const i18nReady = i18n.changeLanguage(bootLocale);
void i18nReady.then(() => {
  syncHtmlLang();
  syncDocumentTitle();
});

export default i18n;
