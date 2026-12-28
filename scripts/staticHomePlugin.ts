// scripts/staticHomePlugin.ts: the static home (what crawlers and people without JS see) mirrors the
// pt landing page (#71 D11). The text comes from the lp.* keys of pt/common.json and the Brazil price from
// the price module: nothing typed by hand into index.html, so the static home does not drift from the landing page.

// The price only goes into the raw HTML when the manager turns on the flag (src/lib/launchFlags.ts).
import { LANDING_SHOW_PRICES } from "../src/lib/launchFlags";
import type { Plugin } from "vite";
import pt from "../src/i18n/locales/pt/common.json";
import { formatPrice, priceForCountry } from "../shared/pricing";

const text = pt as Record<string, string>;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const t = (key: string, vars: Record<string, string> = {}) =>
  escapeHtml(
    Object.entries(vars).reduce((out, [name, value]) => out.replaceAll(`{{${name}}}`, value), text[key] ?? ""),
  );

/** The landing h1 sentence, also used in the title and the social card. */
export const HOME_TAGLINE = `${text["lp.hero.title"]} ${text["lp.hero.focus"]}`;

export function staticHomeHero(): string {
  const br = priceForCountry("BR");
  const monthly = formatPrice(br.monthly, br.currency, "pt-BR");
  const annual = formatPrice(br.annual, br.currency, "pt-BR");
  const list = (prefix: string, count: number) =>
    `<ul>${Array.from({ length: count }, (_, i) => (text[`${prefix}${i + 1}`] ? `<li>${t(`${prefix}${i + 1}`)}</li>` : "")).join("")}</ul>`;
  return `<header class="ld-hero">
          <h1 class="ld-tagline">${t("lp.hero.title")} ${t("lp.hero.focus")}</h1>
          <p class="ld-lede">${t("lp.hero.lede")}</p>
          <p class="ld-lede">${t("lp.hero.trust")}</p>
          <p class="ld-lede">${t("landing.hero.googleCalendar")}</p>
        </header>

        <section aria-label="${t("lp.price.kicker")}">
          <h2>${t("lp.price.title")}</h2>
          <h3>${t("lp.price.free.name")}</h3>
          ${list("lp.price.free.feature", 6)}
          <h3>${t("lp.price.premium.name")}</h3>
          ${LANDING_SHOW_PRICES ? `<p>${monthly} ${t("lp.price.monthly")} · ${annual} ${t("lp.price.annual")}</p>` : ""}
          ${list("lp.price.premium.feature", 5)}
        </section>`;
}

export function staticHomePlugin(): Plugin {
  return {
    name: "eutimea-static-home",
    transformIndexHtml(html) {
      const title = `eutimea — ${escapeHtml(HOME_TAGLINE)}`;
      return html
        .replace(/<header class="ld-hero">[\s\S]*?<\/header>/, staticHomeHero())
        .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
        .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${title}$2`)
        .replace(/(<meta property="og:image:alt" content=")[^"]*(")/, `$1${title}$2`)
        .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${title}$2`);
    },
  };
}
