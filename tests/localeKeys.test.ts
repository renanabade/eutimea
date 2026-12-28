// tests/localeKeys.test.ts: all app text exists in the six languages (#63 A2). A key that exists only in pt shows
// up in Portuguese for someone using the app in another language.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "src", "i18n", "locales");
const languages = ["en", "es", "fr", "it", "de"];
const read = (lang: string, file: string) =>
  JSON.parse(readFileSync(join(root, lang, file), "utf-8")) as Record<string, string>;

describe("translation keys", () => {
  for (const file of readdirSync(join(root, "pt")).filter((name) => name.endsWith(".json"))) {
    it.each(languages)(`${file}: no pt key is missing in %s`, (lang) => {
      const pt = read("pt", file);
      const other = read(lang, file);
      expect(Object.keys(pt).filter((key) => !(key in other))).toEqual([]);
    });
  }
});
