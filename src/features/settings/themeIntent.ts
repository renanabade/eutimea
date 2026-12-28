import { isKnownTheme } from "@shared/themes";

const key = (owner: string) => `eut:settings:theme-intent:${owner}`;
export function readThemeIntent(owner: string): string | null {
  try {
    const value = sessionStorage.getItem(key(owner));
    return isKnownTheme(value) ? value : null;
  } catch {
    return null;
  }
}
export function writeThemeIntent(owner: string, theme: string | null) {
  try {
    if (isKnownTheme(theme)) sessionStorage.setItem(key(owner), theme);
    else sessionStorage.removeItem(key(owner));
  } catch {
    /* The mounted page retains its preview if browser storage is unavailable. */
  }
}
