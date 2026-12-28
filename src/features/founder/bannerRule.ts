// Regra de exibição do banner do Lote Fundador (só web). Função pura: testada em tests/founder.test.ts.
import { isKnownPrivatePath } from "@/app/appPaths";
import { FOUNDER_END, FOUNDER_FINAL_HOURS } from "@shared/founder";

const LANDING = new Set(["/", "/pt", "/en", "/es"]);
/** Páginas que o app nativo abre no navegador interno (lá isNativeApp() é falso): nunca. */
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
/** Retornos de fluxos (Google Calendar, checkout, OAuth) podem cair no navegador interno do app. */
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
  /** Quem está vendo: visitante, conta grátis, conta com plano, ou ainda não se sabe. */
  account: FounderAudience;
}

export type FounderAudience = "guest" | "free" | "premium" | "loading";

/** Visitante vê; conta grátis vê; conta com premium (assinatura ou vitalício) nunca vê. Enquanto a
 *  sessão ou o plano carregam, nada aparece, para não piscar o banner para quem já é assinante. */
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
/** Texto em módulo próprio (não nos JSON de idioma): aparece certo mesmo antes de o i18n carregar.
 *  O lote é vendido em reais no Brasil (R$ 79) e em dólar fora dele (US$ 19). */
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
