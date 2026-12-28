// src/theme/applyTheme.ts — contraparte em runtime do boot inline do index.html.
// Mantém <html data-theme/data-mode> e o localStorage em sincronia quando o usuário troca.

import type { ColorMode } from "@shared/types";
import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";

export const THEME_KEY = "eut:theme";
export const MODE_KEY = "eut:color_mode";

/** O catálogo, na ordem em que Ajustes e o onboarding mostram: Tinta livre e dez temas Premium.
 *  A curadoria de 2026-09-03 aposentou `papel`, `safira`, `granada` e `musgo`; os temas v3
 *  (2026-10-01) trouxeram `aurora` e `terracota` e tiraram `caderno` — a lista completa (e quem
 *  é livre/pago) vive em shared/themes.ts.
 *  Nota: as KEYS internas ("firelink"/"cosmos") ficam — só os RÓTULOS visíveis mudam (i18n
 *  settings.theme.*), pra não renomear token (DESIGN_HOOKS). "firelink" é o Abissal desde
 *  2026-09-03; era Jade antes. */
export const THEMES = [
  "tinta",
  "nord",
  "everforest",
  "catppuccin",
  "neutro",
  "cosmos",
  "firelink",
  "aurora",
  "terracota",
  "mono",
  "rosa",
] as const;
export type ThemeId = (typeof THEMES)[number];
export const THEME_CREDITS: Partial<Record<ThemeId, { name: string; url: string; license: string }>> = {
  nord: { name: "Nord · Sven Greb", url: "https://www.nordtheme.com", license: "/licenses/nord.txt" },
  everforest: {
    name: "Everforest · sainnhe",
    url: "https://github.com/sainnhe/everforest",
    license: "/licenses/everforest.txt",
  },
  catppuccin: {
    name: "Catppuccin · Latte / Frappé",
    url: "https://catppuccin.com",
    license: "/licenses/catppuccin.txt",
  },
};
// TINTA é o PADRÃO da marca (2026-09-03 — decisão do autor; substitui o Neutro de 09-01, que por
// sua vez tinha substituído o próprio Tinta). Contas novas nascem aqui, é o tema pré-selecionado
// pra quem ainda não escolheu, e é onde a conta CAI quando perde acesso a um tema Premium — ou
// quando o tema salvo saiu do catálogo, que é o caso de quem estava em Papel/Safira/Granada/Musgo.
// Usuário que já escolheu mantém o tema salvo (normalizeTheme só cai aqui em tema
// ausente/desconhecido).
// Efeito colateral bem-vindo: as telas PÚBLICAS (landing/login/app-store) já eram fixas em tinta
// por N19 (publicSurfaces.css), então o app logado e o deslogado voltam a abrir com a mesma cara.
export const DEFAULT_THEME: ThemeId = "tinta";

/** Amostras de cor por tema pra prévia (fundo + acento + 2 tons), sem depender do tema ativo.
 *  Fonte única do swatch — consumida pelo onboarding E por Ajustes (paridade, F21).
 *  Os valores espelham o `--bg`/`--accent`/`--cat-N` de cada bloco em tokens.css: sincronizar lá
 *  e aqui na mesma mudança, senão a bolinha promete um tema que a tela não entrega. */
export const THEME_SWATCH: Record<ThemeId, { bg: string; accent: string; a: string; b: string }> = {
  neutro: { bg: "#16110C", accent: "#EAB572", a: "#A9CC9A", b: "#E7A07A" },
  tinta: { bg: "#131518", accent: "#ECEFF3", a: "#4FD1C1", b: "#F28C52" },
  cosmos: { bg: "#0E0A1D", accent: "#B9A0FF", a: "#C4A8FF", b: "#FFA87C" },
  firelink: { bg: "#060F0F", accent: "#5BBFB6", a: "#6CC6BC", b: "#F0A090" },
  aurora: { bg: "#061113", accent: "#6EF0B6", a: "#6EE7B2", b: "#FF9E8A" },
  terracota: { bg: "#160D0A", accent: "#FF9C6C", a: "#B9D38E", b: "#FF9478" },
  mono: { bg: "#0D0D0D", accent: "#F2F2F2", a: "#62C8BA", b: "#E3946F" },
  rosa: { bg: "#1A0D16", accent: "#FF9FC9", a: "#FF9FC9", b: "#FF8F8F" },
  nord: { bg: "#242933", accent: "#88C0D0", a: "#A3BE8C", b: "#D08770" },
  everforest: { bg: "#1E2326", accent: "#A7C080", a: "#83C092", b: "#E69875" },
  catppuccin: { bg: "#1E1E2E", accent: "#FAB387", a: "#CBA6F7", b: "#94E2D5" },
};

/** A MESMA amostra no modo CLARO. O THEME_SWATCH acima nasceu quando o app era escuro por
 *  padrão e mostra o fundo noturno de cada tema — o que, com um tema claro por padrão, fazia o
 *  linho aparecer quase PRETO no exato momento da escolha. Os valores espelham o `--bg` de cada
 *  `[data-theme][data-mode="light"]` em tokens.css: sincronizar ao mudar lá. */
export const THEME_SWATCH_LIGHT: Record<ThemeId, { bg: string; accent: string; a: string; b: string }> = {
  neutro: { bg: "#EFE5D4", accent: "#8C5E24", a: "#4C7650", b: "#A04E2C" },
  tinta: { bg: "#F4F5F6", accent: "#181B1F", a: "#0F8F7E", b: "#C84B1C" },
  cosmos: { bg: "#EEEAF8", accent: "#6A4FD6", a: "#6A4FD6", b: "#C0453A" },
  firelink: { bg: "#E3ECEA", accent: "#2A7774", a: "#2A7774", b: "#AE4E3A" },
  aurora: { bg: "#E8F2F0", accent: "#137A55", a: "#137A55", b: "#B24C35" },
  terracota: { bg: "#F3E5D9", accent: "#B4532A", a: "#5A7426", b: "#A84A28" },
  mono: { bg: "#F4F4F4", accent: "#1A1A1A", a: "#1F756C", b: "#A64827" },
  rosa: { bg: "#FBEEF3", accent: "#C93F7A", a: "#C23C76", b: "#BF4539" },
  nord: { bg: "#ECEFF4", accent: "#45677F", a: "#526F3E", b: "#97533D" },
  everforest: { bg: "#F0F2E6", accent: "#526D36", a: "#3B705C", b: "#955032" },
  catppuccin: { bg: "#EFF1F5", accent: "#9D4B2E", a: "#8839EF", b: "#147D83" },
};

/** Amostra do tema NO MODO EM QUE A PESSOA ESTÁ. Use sempre esta no seletor: a prévia só
 *  ajuda a escolher se mostrar o que a pessoa vai realmente ver. */
export function themeSwatch(theme: ThemeId, mode: ColorMode | string | null | undefined) {
  return (mode === "light" ? THEME_SWATCH_LIGHT : THEME_SWATCH)[theme];
}

/** Normaliza temas antigos/desconhecidos (ex.: "base-dark" do schema inicial) p/ o default. */
export function normalizeTheme(theme: string | null | undefined): string {
  return (THEMES as readonly string[]).includes(theme ?? "") ? (theme as string) : DEFAULT_THEME;
}

// A VOZ TIPOGRÁFICA (5 opções em [data-font]) foi removida em 2026-09-03, junto com a densidade:
// preferências de aparelho que ninguém pedia e que dobravam a superfície visual a manter. O app
// usa a voz editorial (Cinzel + Instrument Sans), que era o padrão. A limpeza da chave antiga do
// localStorage mora em src/lib/store.ts.

export function resolveMode(mode: ColorMode): "light" | "dark" {
  if (mode !== "auto") return mode;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme: string, mode: ColorMode): void {
  const resolved = resolveMode(mode);
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-mode", resolved);
  root.style.colorScheme = resolved;
  // The clock and battery follow the app's mode, not the phone's: a light app on a dark phone
  // would otherwise draw white icons on a white page.
  if (Capacitor.isNativePlatform())
    void SystemBars.setStyle({ style: resolved === "dark" ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(
      () => {},
    );
  try {
    localStorage.setItem(THEME_KEY, theme);
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* localStorage indisponível: aplica só na sessão */
  }
}

/**
 * No modo "auto", segue o sistema AO VIVO: sem isto o auto resolvia uma vez no boot e congelava
 * (o SO virava dark à noite e o app ficava claro até recarregar).
 */
export function watchSystemColorScheme(getTheme: () => string, getMode: () => ColorMode): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (getMode() === "auto") applyTheme(getTheme(), "auto");
  };
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
