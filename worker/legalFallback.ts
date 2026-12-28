// worker/legalFallback.ts — texto de /privacy e /terms em pt no HTML cru (#71 D9).
//
// O revisor do Play, buscadores e quem abre sem JavaScript recebiam só o casco da SPA: título
// certo e nenhum texto. Aqui o mesmo esboço da página React (shared/legal.ts) vira HTML a partir
// das chaves do pt/common.json, sem texto copiado à mão. Com JavaScript ele some antes do primeiro
// paint e o React desenha a página no idioma da pessoa.

import pt from "../src/i18n/locales/pt/common.json";
import {
  PRIVACY_EFFECTIVE_DATE,
  PRIVACY_SECTIONS,
  SUPPORT_EMAIL,
  TERMS_EFFECTIVE_DATE,
  TERMS_SECTIONS,
  type LegalSection,
} from "../shared/legal";

const text = pt as Record<string, string>;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d, 12)),
  );
}

function section({ key, list }: LegalSection): string {
  const title = `<h2>${escapeHtml(text[`${key}.title`] ?? "")}</h2>`;
  if (list) {
    const items = Array.from({ length: list }, (_, i) => `<li>${escapeHtml(text[`${key}.${i + 1}`] ?? "")}</li>`).join(
      "",
    );
    return `<section>${title}<ul>${items}</ul></section>`;
  }
  return `<section>${title}<p>${escapeHtml(text[`${key}.text`] ?? "")}</p></section>`;
}

const PAGES = {
  "/privacy": { prefix: "privacy", date: PRIVACY_EFFECTIVE_DATE, sections: PRIVACY_SECTIONS },
  "/terms": { prefix: "terms", date: TERMS_EFFECTIVE_DATE, sections: TERMS_SECTIONS },
} as const;

/** Páginas públicas sem data efetiva (/support, /delete-account): seções por prefixo, com e-mail opcional. */
const PLAIN_PAGES = {
  "/support": {
    prefix: "support",
    sections: ["contact", "account", "billing", "deletion", "removed", "platforms", "legal"],
    email: "contact",
  },
  "/delete-account": { prefix: "deleteAccount", sections: ["what", "app", "email", "after"], email: "email" },
} as const;

function plainFallback(path: string): string | null {
  const page = PLAIN_PAGES[path as keyof typeof PLAIN_PAGES];
  if (!page) return null;
  const t = (key: string) => escapeHtml(text[`${page.prefix}.${key}`] ?? "");
  const body = page.sections
    .map((name) => {
      const link = name === page.email ? ` <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>` : "";
      return `<section><h2>${t(`${name}.title`)}</h2><p>${t(`${name}.text`)}${link}</p></section>`;
    })
    .join("");
  return (
    `<style>html[data-js] [data-static-legal]{display:none}</style>` +
    `<main class="eut-legal" data-static-legal><header><p>eutimea</p><h1>${t("title")}</h1><p>${t("lede")}</p></header><article>${body}</article></main>`
  );
}

/** O HTML do documento legal em pt, ou null para outras rotas. */
export function legalFallback(path: string): string | null {
  const page = PAGES[path as keyof typeof PAGES];
  if (!page) return plainFallback(path);
  const t = (key: string, vars: Record<string, string> = {}) =>
    escapeHtml(
      Object.entries(vars).reduce(
        (out, [name, value]) => out.replaceAll(`{{${name}}}`, value),
        text[`${page.prefix}.${key}`] ?? "",
      ),
    );
  const contact = `<section><h2>${t("contact.title")}</h2><p>${t("contact.text")} <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p></section>`;
  return (
    `<style>html[data-js] [data-static-legal]{display:none}</style>` +
    `<main class="eut-legal" data-static-legal><header><p>eutimea</p><h1>${t("title")}</h1><p>${t("lede")}</p>` +
    `<p>${t("updated", { date: longDate(page.date) })}</p></header><article>${page.sections.map(section).join("")}${contact}</article></main>`
  );
}
