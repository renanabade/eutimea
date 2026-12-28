// src/theme/applyTheme.ts: runtime counterpart of the inline boot in index.html. Keeps <html data-theme/data-mode>
// and localStorage in sync when the user switches.

import type { ColorMode } from "@shared/types";
import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";

export const THEME_KEY = "eut:theme";
export const MODE_KEY = "eut:color_mode";

/**
 * The catalog, in the order Settings and onboarding show it: free Ink and ten Premium themes. The 2026-09-03
 * curation retired `papel`, `safira`, `granada` and `musgo`; the v3 themes (2026-10-01) brought `aurora` and
 * `terracota` and removed `caderno`. The full list (and who is free/paid) lives in shared/themes.ts. Note: the
 * internal KEYS ("firelink"/"cosmos") stay; only the visible LABELS change (i18n settings.theme.*), so as not to
 * rename tokens (DESIGN_HOOKS). "firelink" has been the Abyssal since 2026-09-03; it was Jade before.
 */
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
// TINTA is the brand DEFAULT (2026-09-03, product decision; replaces the Neutral of 09-01, which in turn had
// replaced Tinta itself). New accounts are born here, it is the preselected theme for whoever has not chosen yet,
// and it is where the account FALLS when it loses access to a Premium theme, or when the saved theme left the
// catalog, which is the case of whoever was on Papel/Safira/Granada/Musgo. A user who already chose keeps the saved
// theme (normalizeTheme only falls here on a missing/unknown theme). Welcome side effect: the PUBLIC screens
// (landing/login/app-store) were already fixed on tinta by N19 (publicSurfaces.css), so the logged-in and
// logged-out app open with the same face again.
export const DEFAULT_THEME: ThemeId = "tinta";

/**
 * Color samples per theme for the preview (background + accent + 2 tones), independent of the active theme. Single
 * source of the swatch, consumed by onboarding AND Settings (parity, F21). The values mirror the
 * `--bg`/`--accent`/`--cat-N` of each block in tokens.css: sync there and here in the same change, otherwise the
 * dot promises a theme the screen does not deliver.
 */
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

/**
 * The SAME sample in LIGHT mode. THEME_SWATCH above was born when the app was dark by default and shows each
 * theme's night background, which, with a light theme by default, made linen look almost BLACK at the exact moment
 * of choosing. The values mirror the `--bg` of each `[data-theme][data-mode="light"]` in tokens.css: sync when
 * changing there.
 */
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

/**
 * Theme sample IN THE MODE THE PERSON IS IN. Always use this in the selector: the preview only helps choose if it
 * shows what the person will actually see.
 */
export function themeSwatch(theme: ThemeId, mode: ColorMode | string | null | undefined) {
  return (mode === "light" ? THEME_SWATCH_LIGHT : THEME_SWATCH)[theme];
}

/** Normalizes old/unknown themes (e.g. "base-dark" from the initial schema) to the default. */
export function normalizeTheme(theme: string | null | undefined): string {
  return (THEMES as readonly string[]).includes(theme ?? "") ? (theme as string) : DEFAULT_THEME;
}

// The TYPOGRAPHIC VOICE (5 options in [data-font]) was removed on 2026-09-03, along with density: device
// preferences nobody asked for that doubled the visual surface to maintain. The app uses the editorial voice
// (Cinzel + Instrument Sans), which was the default. Cleanup of the old localStorage key lives in src/lib/store.ts.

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
    /* localStorage unavailable: applies only in the session */
  }
}

/**
 * In "auto" mode, follows the system LIVE: without this, auto resolved once at boot and froze (the OS turned dark
 * at night and the app stayed light until reload).
 */
export function watchSystemColorScheme(getTheme: () => string, getMode: () => ColorMode): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (getMode() === "auto") applyTheme(getTheme(), "auto");
  };
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
