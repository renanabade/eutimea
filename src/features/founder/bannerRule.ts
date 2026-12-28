// Display rule of the Founder Batch banner (web only). Pure function: tested in tests/founder.test.ts.
import { isKnownPrivatePath } from "@/app/appPaths";
import { FOUNDER_END, FOUNDER_FINAL_HOURS } from "@shared/founder";

const LANDING = new Set(["/", "/pt", "/en", "/es"]);
/** Pages the native app opens in the in-app browser (there isNativeApp() is false): never. */
const NEVER = new Set([
  "/privacy",
  "/terms",
  "/support",
  "/delete-account",
  "/native-auth",
  "/verify-email",
  "/reset-password",
  "/login",
  "/signup",
]);
/** Returns from flows (Google Calendar, checkout, OAuth) may land in the app's in-app browser. */
const FLOW_PARAMS = ["google", "checkout", "onboarding", "state", "code", "challenge", "native", "reauth"];

export interface BannerContext {
  native: boolean;
  hostname: string;
  dev: boolean;
  path: string;
  search: string;
  apiBanner: boolean;
  now: number;
  dismissed: boolean;
  /** Who is viewing: visitor, free account, account with a plan, or not yet known. */
  account: FounderAudience;
}

export type FounderAudience = "guest" | "free" | "premium" | "loading";

/**
 * A visitor sees it; a free account sees it; an account with premium (subscription or lifetime) never does. While
 * the session or the plan loads, nothing appears, so the banner does not flash for those who are already
 * subscribers.
 */
export function founderAudience(
  user: { pending: boolean; signedIn: boolean },
  plan: { pending: boolean; failed: boolean; status?: string; lifetime?: boolean },
): FounderAudience {
  if (user.pending) return "loading";
  if (!user.signedIn) return "guest";
  if (plan.pending || plan.failed || !plan.status) return "loading";
  if (plan.lifetime || plan.status === "active" || plan.status === "trialing") return "premium";
  return "free";
}

export function bannerAllowedHere(ctx: Omit<BannerContext, "apiBanner" | "now" | "dismissed" | "account">): boolean {
  if (ctx.native) return false;
  const host = ctx.hostname.toLowerCase();
  if (host !== "eutimea.com" && !(ctx.dev && (host === "localhost" || host === "127.0.0.1"))) return false;
  const path = ctx.path.length > 1 ? ctx.path.replace(/\/$/, "") : ctx.path;
  if (NEVER.has(path)) return false;
  const params = new URLSearchParams(ctx.search);
  if (FLOW_PARAMS.some((p) => params.has(p))) return false;
  return LANDING.has(path) || isKnownPrivatePath(path);
}

export function showFounderBanner(ctx: BannerContext): boolean {
  return (
    bannerAllowedHere(ctx) &&
    ctx.apiBanner &&
    ctx.now < FOUNDER_END &&
    !ctx.dismissed &&
    (ctx.account === "guest" || ctx.account === "free")
  );
}

type BannerCopy = { text: string; final: string; action: string };
/**
 * Text in its own module (not in the language JSONs): shows correctly even before i18n loads. The batch is sold in
 * reais in Brazil (R$ 79) and in dollars outside it (US$ 19).
 */
const COPY: Record<"pt" | "en" | "es" | "de" | "fr" | "it", BannerCopy> = {
  pt: {
    text: "Lote Fundador 2027: eutimea Vitalício por R$ 79 (só até 31/12 ou 50 vagas)",
    final: "Últimas horas: eutimea Vitalício por R$ 79 (até 31/12 às 23h59)",
    action: "Garantir vaga",
  },
  en: {
    text: "2027 Founder Batch: eutimea Lifetime for $19 (until Dec 31 or 50 spots)",
    final: "Final hours: eutimea Lifetime for $19 (until Dec 31, 11:59 PM BRT)",
    action: "Claim spot",
  },
  es: {
    text: "Lote Fundador 2027: eutimea de por vida por US$ 19 (hasta el 31/12 o 50 plazas)",
    final: "Últimas horas: eutimea de por vida por US$ 19 (hasta el 31/12 a las 23:59 BRT)",
    action: "Reservar plaza",
  },
  de: {
    text: "Gründer-Kontingent 2027: eutimea lebenslang für 19 US$ (bis 31.12. oder 50 Plätze)",
    final: "Letzte Stunden: eutimea lebenslang für 19 US$ (bis 31.12., 23:59 BRT)",
    action: "Platz sichern",
  },
  fr: {
    text: "Lot Fondateur 2027 : eutimea à vie pour 19 $ US (jusqu’au 31/12 ou 50 places)",
    final: "Dernières heures : eutimea à vie pour 19 $ US (jusqu’au 31/12 à 23 h 59 BRT)",
    action: "Réserver ma place",
  },
  it: {
    text: "Lotto Fondatori 2027: eutimea a vita per 19 US$ (fino al 31/12 o 50 posti)",
    final: "Ultime ore: eutimea a vita per 19 US$ (fino al 31/12 alle 23:59 BRT)",
    action: "Prenota il posto",
  },
};

export function founderBannerCopy(language: string, now: number): { text: string; action: string; href: string } {
  const code = language.toLowerCase().split("-")[0] as keyof typeof COPY;
  const copy = COPY[code] ?? COPY.en;
  return {
    text: now >= FOUNDER_FINAL_HOURS ? copy.final : copy.text,
    action: copy.action,
    href: code === "pt" ? "/fundador" : "/founder",
  };
}
