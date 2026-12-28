import { describe, expect, it } from "vitest";
import { documentTitleKey } from "../src/i18n";
import pt from "../src/i18n/locales/pt/common.json";
import en from "../src/i18n/locales/en/common.json";
import es from "../src/i18n/locales/es/common.json";
import de from "../src/i18n/locales/de/common.json";
import fr from "../src/i18n/locales/fr/common.json";
import it_ from "../src/i18n/locales/it/common.json";

// #89 E1/D4: o título da aba segue o idioma ativo nas páginas públicas.
describe("título da aba por idioma", () => {
  it("cada página pública tem a própria chave, e o resto do app usa a da home", () => {
    expect(documentTitleKey("/privacy")).toBe("meta.title.privacy");
    expect(documentTitleKey("/terms/")).toBe("meta.title.terms");
    expect(documentTitleKey("/login")).toBe("meta.title.login");
    expect(documentTitleKey("/")).toBe("meta.title.home");
    expect(documentTitleKey("/settings")).toBe("meta.title.home");
  });

  it("as chaves existem nos 6 idiomas", () => {
    const paths = ["/", "/privacy", "/terms", "/changelog", "/support", "/app", "/login", "/signup"];
    for (const locale of [pt, en, es, de, fr, it_] as Record<string, string>[]) {
      for (const path of paths) expect(locale[documentTitleKey(path)], path).toMatch(/eutimea/);
    }
    expect((en as Record<string, string>)[documentTitleKey("/privacy")]).toBe("Privacy Policy — eutimea");
  });
});
