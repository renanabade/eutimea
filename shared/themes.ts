// shared/themes.ts: WHAT IS FREE AND WHAT IS PREMIUM. A single list, worker and client.
//
// The KEYS are internal and historical; the visible LABELS live in i18n (settings.theme.*). Do not rename tokens, a
// rule in force since always (DESIGN_HOOKS), which is why "Jade" is `firelink` and "Ametista" is `cosmos`: the
// screen names changed, the identifiers stayed.
//
// This list lives in shared/ because both ends need it, for DIFFERENT reasons:
//   • the worker AUTHORIZES with it (PATCH /me rejects a Premium theme without entitlement): the real gate;
//   • the client DRAWS with it (badge, preview instead of applying), and drawing protects nothing.
// If the two diverge, the screen offers what the server rejects. One list, two consumers.

/**
 * Free for any account. `tinta` is the brand default (see DEFAULT_THEME). `neutro` (Linho) and `nord` became free
 * again on 2026-10-31 (#90, free theme preview): three themes to try before premium.
 */
export const FREE_THEMES = ["tinta", "neutro", "nord"] as const;

/**
 * Premium. `firelink` (Abissal) and `cosmos` (Ametista) STARTED free and became paid on 2026-09-03; `neutro`
 * (Linho) made the same transition on 2026-09-22. Whoever already used these themes has a permanent claim and loses
 * nothing (migrations/0049 and 0076).
 *
 * The 2026-09-03 curation removed `papel` (free) and `safira`/`granada`/`musgo` (paid) from the catalog: they were
 * hue variations over the same composition. Whoever is on one of them falls to DEFAULT_THEME through
 * normalizeTheme: a removed theme is "unknown", the case it already handled since the initial schema. There is no
 * migration: no `users` row needs to change, and leftover claims in theme_claims are inert (canUseTheme only looks
 * at known themes).
 *
 * v3 themes (2026-10-01): `aurora` and `terracota` come in and `caderno` goes out, by the same rule. Caderno was
 * always Premium and never had a claim, so nobody loses an acquired right.
 */
export const PREMIUM_THEMES = [
  "cosmos",
  "firelink",
  "mono",
  "rosa",
  "aurora",
  "terracota",
  "everforest",
  "catppuccin",
] as const;

export type FreeTheme = (typeof FREE_THEMES)[number];
export type PremiumTheme = (typeof PREMIUM_THEMES)[number];
export type KnownTheme = FreeTheme | PremiumTheme;

export const ALL_THEMES: readonly KnownTheme[] = [...FREE_THEMES, ...PREMIUM_THEMES];

export function isKnownTheme(theme: string | null | undefined): theme is KnownTheme {
  return !!theme && (ALL_THEMES as readonly string[]).includes(theme);
}

export function isPremiumTheme(theme: string | null | undefined): boolean {
  return !!theme && (PREMIUM_THEMES as readonly string[]).includes(theme);
}

/**
 * Can the account USE this theme?
 *
 * Two doors, and the difference between them is the heart of this:
 *
 *   • CLAIM = PERMANENT unlock. It is the acquired right of whoever used Jade/Ametista before they became paid.
 *     Does not depend on a plan, does not expire, cannot be revoked.
 *   • FEATURE = access WHILE the plan stands. Cancelling the plan closes the door, and selecting a theme during the
 *     subscription does NOT create a claim, otherwise one month of a plan would become a permanent right to the
 *     whole catalog.
 */
export function canUseTheme(theme: string, opts: { claims: readonly string[]; premiumThemes: boolean }): boolean {
  if (!isKnownTheme(theme)) return false;
  if (!isPremiumTheme(theme)) return true;
  return opts.claims.includes(theme) || opts.premiumThemes;
}
