import { useEffect, useState } from "react";
import { inferPriceCountry, priceForCountry, type CountryPrice } from "@shared/pricing";
import { detectBrowserTimeZone } from "./region";

// O preço do Premium vem de shared/pricing.ts (país → faixa → preço), o mesmo módulo do Checkout.
// O país é `users.price_country` na conta logada e GET /api/pricing (IP) fora dela; idioma,
// `users.region` e `users.currency` não decidem preço.
export { annualPerMonth, formatPrice, priceForCountry, type CountryPrice } from "@shared/pricing";

function browserGuess(): CountryPrice {
  return priceForCountry(
    inferPriceCountry({
      timeZone: detectBrowserTimeZone(),
      language: typeof navigator === "undefined" ? undefined : navigator.language,
    }),
  );
}

/** Preço para quem ainda não tem conta: o país do IP (GET /api/pricing). O navegador só desempata
 *  quando o servidor não sabe o país. */
export function useVisitorPrice(): CountryPrice {
  const [price, setPrice] = useState(browserGuess);
  useEffect(() => {
    let alive = true;
    fetch("/api/pricing", { credentials: "omit" })
      .then((r) => (r.ok ? (r.json() as Promise<{ country: string | null; source: "ip" | "default" }>) : null))
      .then((body) => {
        if (alive && body?.source === "ip" && body.country) setPrice(priceForCountry(body.country));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return price;
}
