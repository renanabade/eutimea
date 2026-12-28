// src/i18n/index.ts — react-i18next. SÓ a chrome da UI passa por aqui.
// FRONTEIRA DURA (CONTRACTS §8): nenhum valor digitado pelo usuário entra no t().
// Idioma inicial: escolha salva > detecção do navegador/sistema > INGLÊS (default p/ não-reconhecido).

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
  // Vite embute arquivo pequeno como URL data:, e a CSP (connect-src 'self') bloqueia fetch dela.
  // O conteúdo já está na URL: decodifica direto.
  if (url.startsWith("data:")) {
    const [meta, payload = ""] = url.slice(5).split(",", 2);
    const bytes = meta!.endsWith(";base64")
      ? Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(payload));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  // Prazo curto e nova tentativa direto à rede: um service worker preso não deixa mais a tela em
  // branco por 15 s nem derruba a abertura para o inglês na primeira falha passageira.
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

/** No pt o CLDR põe 0 em "one" ("0 conclusão"); em português se diz "0 conclusões". O i18next
 *  procura `_zero` quando count é 0, então o zero herda a forma `_other` onde não houver `_zero`. */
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

/** Detecta o idioma pela língua do navegador/sistema; se não reconhecer, INGLÊS (estratégia de alcance). */
export function detectLocale(): AppLocale {
  try {
    const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
    for (const l of langs) {
      const base = (l || "").toLowerCase().split("-")[0];
      if ((APP_LOCALES as readonly string[]).includes(base)) return base as AppLocale;
    }
  } catch {
    /* ambiente sem navigator */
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

/** Catálogos em voo, um por idioma: duas escolhas do mesmo idioma compartilham a requisição, e
 *  uma falha sai do mapa para que a próxima tentativa busque de novo (nada falho fica em cache). */
const inflight = new Map<string, Promise<void>>();

/** Garante o catálogo do idioma na memória. Rejeita se o fetch falhar (503, offline, timeout);
 *  idioma desconhecido ou já carregado resolve na hora. Não troca o idioma da interface. */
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

/** Idioma de fato aplicado na interface (catálogo carregado), não o último pedido. */
export function appliedLocale(): AppLocale {
  const base = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().split("-")[0];
  return (APP_LOCALES as readonly string[]).includes(base!) ? (base as AppLocale) : "en";
}

// O carregamento é assíncrono: uma escolha antiga não pode sobrescrever uma mais nova quando o
// catálogo dela chega por último. Se o catálogo falhar, a interface fica no idioma legível atual
// (não troca para um idioma sem texto, que cairia no inglês fingindo ser outro).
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

// <html lang> acompanha o idioma da chrome (a11y/leitores de tela; o index.html nasce "pt" fixo).
const syncHtmlLang = () => {
  try {
    document.documentElement.lang = i18n.resolvedLanguage ?? "en";
  } catch {
    /* ambiente sem DOM (testes) */
  }
};
i18n.on("languageChanged", syncHtmlLang);

/** Título da aba por página pública (#89). O Worker já serve o título em pt no HTML (buscador);
 *  aqui ele segue o idioma ativo e troca junto com o seletor, sem recarregar. As telas do app
 *  ficam com o título da home, como no HTML estático. */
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
const syncDocumentTitle = () => {
  try {
    if (!i18n.exists(documentTitleKey("/"))) return; // idioma ainda carregando
    document.title = i18n.t(documentTitleKey(window.location.pathname));
  } catch {
    /* ambiente sem DOM (testes) */
  }
};
i18n.on("languageChanged", syncDocumentTitle);
try {
  window.addEventListener("popstate", syncDocumentTitle);
} catch {
  /* ambiente sem DOM (testes) */
}
/** /pt, /en e /es abrem a landing naquele idioma, acima da escolha guardada (é o endereço que foi pedido). */
export const LANDING_LOCALE_PATHS: Readonly<Record<string, AppLocale>> = { "/pt": "pt", "/en": "en", "/es": "es" };
const pathLocale = (() => {
  try {
    return LANDING_LOCALE_PATHS[window.location.pathname.replace(/\/$/, "")] ?? null;
  } catch {
    return null;
  }
})();
/** Idioma pedido no boot (rota da landing > escolha salva > aparelho). Se o catálogo dele não
 *  carregar, a interface abre em inglês e o store expõe a falha para nova tentativa. */
export const bootLocale = (pathLocale ?? stored ?? detectLocale()) as string;
export const isLandingLocalePath = pathLocale !== null;
export const i18nReady = i18n.changeLanguage(bootLocale);
void i18nReady.then(() => {
  syncHtmlLang();
  syncDocumentTitle();
});

export default i18n;
