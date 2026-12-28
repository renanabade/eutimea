import { useEffect, useState } from "react";
import { inferPriceCountry, priceForCountry, type CountryPrice } from "@shared/pricing";
import { detectBrowserTimeZone } from "./region";

// The Premium price comes from shared/pricing.ts (country → tier → price), the same module as Checkout. The country
// is `users.price_country` for a logged-in account and GET /api/pricing (IP) otherwise; language, `users.region`
// and `users.currency` do not decide price.
export { annualPerMonth, formatPrice, priceForCountry, type CountryPrice } from "@shared/pricing";

function browserGuess(): CountryPrice {
  return priceForCountry(
    inferPriceCountry({
      timeZone: detectBrowserTimeZone(),
      language: typeof navigator === "undefined" ? undefined : navigator.language,
    }),
  );
}

/**
 * Price for whoever has no account yet: the IP country (GET /api/pricing). The browser only breaks the tie when the
 * server does not know the country.
 */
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
