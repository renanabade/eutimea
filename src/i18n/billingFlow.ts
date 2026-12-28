import pt from "./locales/pt/billing-flow.json";
import en from "./locales/en/billing-flow.json";
import es from "./locales/es/billing-flow.json";
import de from "./locales/de/billing-flow.json";
import fr from "./locales/fr/billing-flow.json";
import it from "./locales/it/billing-flow.json";

const copy = { pt, en, es, de, fr, it };
export function billingFlowText(language: string) {
  return copy[language.split("-")[0] as keyof typeof copy] ?? en;
}
