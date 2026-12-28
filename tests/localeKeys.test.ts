// tests/localeKeys.test.ts — todo texto do app existe nos seis idiomas (#63 A2). Uma chave que só
// existe em pt aparece em português para quem usa o app em outro idioma.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "src", "i18n", "locales");
const languages = ["en", "es", "fr", "it", "de"];
const read = (lang: string, file: string) =>
  JSON.parse(readFileSync(join(root, lang, file), "utf-8")) as Record<string, string>;

describe("chaves de tradução", () => {
  for (const file of readdirSync(join(root, "pt")).filter((name) => name.endsWith(".json"))) {
    it.each(languages)(`${file}: nenhuma chave do pt falta em %s`, (lang) => {
      const pt = read("pt", file);
      const other = read(lang, file);
      expect(Object.keys(pt).filter((key) => !(key in other))).toEqual([]);
    });
  }
});
