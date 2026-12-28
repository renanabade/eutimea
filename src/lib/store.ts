// src/lib/store.ts — estado de UI pequeno e global (Zustand). NUNCA estado de "done" aqui:
// conclusão é espelho do servidor por chave (CONTRACTS §1). Isto guarda só preferências/chrome.

import { create } from "zustand";
import type { ColorMode, Locale } from "@shared/types";
import { applyTheme, normalizeTheme } from "@/theme/applyTheme";
import i18n, { APP_LOCALES, appliedLocale, bootLocale, detectLocale, i18nReady, loadLocale } from "@/i18n";

/** Chave local do aviso de tema perdido. Mora aqui, junto das outras `eut:*`, e não no guard —
 *  o guard importa o store, e a volta faria ciclo. */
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
  /** Idioma APLICADO: o catálogo está carregado e a interface já fala esta língua. É o que o
   *  seletor mostra, o que vai para `eut:locale` e o que `<html lang>` reflete. */
  locale: Locale;
  /** Idioma pedido cujo catálogo ainda está chegando (null = nada em andamento). */
  pendingLocale: Locale | null;
  /** Idioma pedido cujo catálogo não carregou (503, offline). A interface segue em `locale`. */
  localeError: Locale | null;
  activeCategoryId: string | null;
  /** O Assistente é uma camada sobre o app (popup no desktop, tela cheia no mobile), não uma
   * rota — abrir não muda a URL nem tira a pessoa de onde ela está. */
  assistantOpen: boolean;
  /** Busca global (Ctrl/⌘K): camada sobre o app, como o Assistente; não muda a rota. */
  searchOpen: boolean;
  /** Abre a escolha de assinatura sem obrigar a pessoa a gastar os usos gratuitos primeiro. */
  assistantCheckoutOpen: boolean;
  /** A pessoa acabou de voltar do Checkout da Stripe. O webhook que libera o plano é assíncrono e
   * costuma chegar DEPOIS do redirecionamento — sem esta marca, quem pagou reabria o app na mesma
   * tela de "assinar" e concluía que o pagamento falhou. Enquanto ela vale, a tela espera. */
  assistantCheckoutReturn: boolean;
  /** O Assistente está gerando uma resposta agora — o anel da barra/nav respira mais fundo. */
  assistantWorking: boolean;
  /** Conversas com execução do Assistente em andamento que o app acompanha mesmo com o painel
   *  fechado, para avisar quando terminar. Só ids (sessionStorage), nunca texto. */
  assistantWatch: string[];
  /** Algo terminou ou espera a pessoa enquanto ela estava em outra tela: ponto no ícone. */
  assistantAttention: boolean;
  /** Qual tema Premium a conta acabou de perder (fim do plano), ou null. Mora AQUI, e não num
   *  `useState` de Ajustes, porque quem escreve é o guard do tema — que só decide depois que
   *  `useAuth` e `usePremium` respondem, ou seja, sempre depois do primeiro render de qualquer
   *  tela. Semeado uma vez, o aviso nunca chegava a aparecer na visita em que importa. */
  themeLost: string | null;
  setTheme: (theme: string) => void;
  setColorMode: (mode: ColorMode) => void;
  /** Pede um idioma; resolve true só quando ele foi aplicado e salvo neste aparelho. */
  setLocale: (locale: Locale) => Promise<boolean>;
  /** Tenta de novo o idioma que falhou, sem passar por outro idioma. */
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
    /* sem storage: vale só nesta página */
  }
}
/** Só a escolha mais recente pode mexer no estado de idioma: uma resposta lenta de um pedido
 *  antigo não volta a tela, o seletor nem o `eut:locale` para trás. */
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
    /* sem storage: vale só nesta página */
  }
}

export const useUIStore = create<UIState>((set, get) => ({
  theme: normalizeTheme(localStorage.getItem("eut:theme")),
  colorMode: (localStorage.getItem("eut:color_mode") as ColorMode) ?? "auto",
  // mesma fonte do i18n (escolha salva > navegador/sistema > inglês) — evita o seletor destacar
  // "Português" num navegador inglês enquanto a UI já está em inglês (inconsistência do #89).
  // O boot do i18n corrige para o idioma de fato aplicado (ver o fim do arquivo).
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
    // Pendente, sem fingir a troca: seletor, `eut:locale` e `<html lang>` ficam no idioma atual.
    set({ pendingLocale: locale, localeError: null });
    try {
      await loadLocale(locale);
    } catch {
      if (latest()) set({ pendingLocale: null, localeError: locale });
      return false;
    }
    if (!latest()) return false;
    await i18n.changeLanguage(locale); // troca a chrome da UI em runtime
    const applied = appliedLocale() === locale;
    // Se outro pedido chegou enquanto este aplicava, a tela já está neste idioma: o estado acompanha
    // o que está aplicado, mas o pendente/erro pertencem ao pedido mais novo.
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
    // o localStorage é durabilidade (o aviso sobrevive a um reload), não a fonte que a tela lê.
    try {
      if (themeLost) localStorage.setItem(THEME_LOST_KEY, themeLost);
      else localStorage.removeItem(THEME_LOST_KEY);
    } catch {
      /* sem storage: o aviso vale só nesta sessão, que já basta */
    }
    set({ themeLost });
  },
}));

// Boot: o store passa a refletir o idioma que o i18n conseguiu aplicar. Se o catálogo pedido (rota
// da landing, escolha salva ou aparelho) não carregou, a interface abre em inglês e a falha fica
// visível para tentar de novo. Nada é gravado aqui: a rota /pt, /en, /es só exibe a landing.
void i18nReady.then(() => {
  if (localeRequest !== 0) return; // a pessoa já escolheu algo depois do boot
  const wanted = bootLocale.toLowerCase().split("-")[0];
  const locale = appliedLocale();
  useUIStore.setState({
    locale,
    pendingLocale: null,
    localeError: isLocale(wanted) && wanted !== locale ? wanted : null,
  });
});

// 2026-09-03 · DENSIDADE E VOZ TIPOGRÁFICA SAÍRAM. Eram preferências de aparelho que ninguém
// pedia e que dobravam a superfície visual a manter. Esconder o seletor não bastaria: quem já
// tinha escolhido ficaria preso numa aparência sem controle. As chaves antigas são apagadas uma
// vez, aqui — depois disso não há nada a normalizar, porque não há mais o que ler.
for (const morta of ["eut:density", "eut:font"]) {
  try {
    localStorage.removeItem(morta);
  } catch {
    /* sem storage: nada a limpar */
  }
}
