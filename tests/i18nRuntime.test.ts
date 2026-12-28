// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next, useTranslation } from "react-i18next";
import { APP_LOCALES, type AppLocale } from "../src/i18n";

const localesRoot = join(__dirname, "..", "src", "i18n", "locales");
const featureFiles = ["onboarding.json", "statistics.json", "notifications.json", "reading.json"];

function loadLocaleBundle(locale: AppLocale): Record<string, string> {
  const merged = Object.assign(
    {},
    JSON.parse(readFileSync(join(localesRoot, locale, "common.json"), "utf-8")) as Record<string, string>,
    ...featureFiles.map(
      (file) => JSON.parse(readFileSync(join(localesRoot, locale, file), "utf-8")) as Record<string, string>,
    ),
  );
  if (locale === "pt") {
    for (const key of Object.keys(merged)) {
      if (!key.endsWith("_one")) continue;
      const base = key.slice(0, -"_one".length);
      const other = merged[`${base}_other`];
      if (other !== undefined && merged[`${base}_zero`] === undefined) merged[`${base}_zero`] = other;
    }
  }
  return merged;
}

function Probe({ keys }: { keys: Array<{ key: string; options?: Record<string, unknown> }> }) {
  const { t } = useTranslation();
  return createElement(
    "div",
    null,
    keys.map((entry, idx) => createElement("p", { key: idx, "data-key": entry.key }, t(entry.key, entry.options))),
  );
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("compatibilidade i18next 26.x + react-i18next 15 nos 6 idiomas (T1 A1.2)", () => {
  it("inicializa com fallback em inglês, interpolação e pluralização (incluindo zero em pt)", async () => {
    const enBundle = loadLocaleBundle("en");
    const ptBundle = loadLocaleBundle("pt");
    const instance = createInstance();
    await instance.use(initReactI18next).init({
      resources: {
        en: { common: { ...enBundle, "test.onlyEn": "English fallback {{label}}" } },
        pt: { common: ptBundle },
      },
      supportedLngs: [...APP_LOCALES],
      load: "languageOnly",
      ns: ["common"],
      defaultNS: "common",
      lng: "pt",
      fallbackLng: "en",
      interpolation: { escapeValue: false },
    });

    expect(instance.t("tasks.recovery.subsequent", { count: 0 })).toContain("0");
    expect(instance.t("tasks.recovery.subsequent", { count: 0 })).toBe(
      ptBundle["tasks.recovery.subsequent_other"].replace("{{count}}", "0"),
    );
    expect(instance.t("tasks.recovery.subsequent", { count: 1 })).toBe(
      ptBundle["tasks.recovery.subsequent_one"].replace("{{count}}", "1"),
    );
    expect(instance.t("tasks.recovery.subsequent", { count: 3 })).toBe(
      ptBundle["tasks.recovery.subsequent_other"].replace("{{count}}", "3"),
    );
    expect(instance.t("test.onlyEn", { label: "ok" })).toBe("English fallback ok");

    await act(async () => {
      root.render(
        createElement(
          I18nextProvider,
          { i18n: instance },
          createElement(Probe, {
            keys: [
              { key: "tasks.recovery.subsequent", options: { count: 2 } },
              { key: "test.onlyEn", options: { label: "react" } },
            ],
          }),
        ),
      );
    });
    const texts = Array.from(host.querySelectorAll("p")).map((el) => el.textContent);
    expect(texts).toEqual([
      ptBundle["tasks.recovery.subsequent_other"].replace("{{count}}", "2"),
      "English fallback react",
    ]);
  });

  it.each(APP_LOCALES)(
    "smoke em %s: carrega dicionário completo, interpola, pluraliza e renderiza traduções longas",
    async (locale) => {
      const bundle = loadLocaleBundle(locale);
      const enBundle = loadLocaleBundle("en");
      const instance = createInstance();
      await instance.use(initReactI18next).init({
        resources: {
          en: { common: enBundle },
          [locale]: { common: bundle },
        },
        supportedLngs: [...APP_LOCALES],
        load: "languageOnly",
        ns: ["common"],
        defaultNS: "common",
        lng: locale,
        fallbackLng: "en",
        interpolation: { escapeValue: false },
      });

      const longestEntry = Object.entries(bundle)
        .filter(([, value]) => typeof value === "string" && !value.includes("{{"))
        .sort((a, b) => b[1].length - a[1].length)[0];
      expect(longestEntry).toBeTruthy();
      const [longestKey, longestText] = longestEntry!;
      expect(longestText.length).toBeGreaterThan(80);

      await act(async () => {
        root.render(
          createElement(
            I18nextProvider,
            { i18n: instance },
            createElement(Probe, {
              keys: [
                { key: "tasks.recovery.title" },
                { key: "tasks.recovery.subsequent", options: { count: 1 } },
                { key: "tasks.recovery.subsequent", options: { count: 4 } },
                { key: longestKey },
              ],
            }),
          ),
        );
      });

      const rendered = Array.from(host.querySelectorAll("p")).map((el) => el.textContent);
      expect(rendered[0]).toBe(bundle["tasks.recovery.title"]);
      expect(rendered[1]).toContain("1");
      expect(rendered[2]).toContain("4");
      expect(rendered[3]).toBe(longestText);
      for (const line of rendered) {
        expect(line).toBeTruthy();
        expect(line).not.toContain("{{");
      }
    },
  );
});
