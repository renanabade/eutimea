import type { Env } from "../env";
import { inferPriceCountry, priceForCountry, type CountryPrice } from "../../shared/pricing";

/** Country of the IP according to Cloudflare; `XX`/`T1`/absent become undefined in `inferPriceCountry`. */
export const ipCountry = (header: (name: string) => string | undefined) => header("CF-IPCountry") ?? null;

/**
 * Sets the account's pricing country the first time (sign-up, or an account older than #67) and returns the price.
 * After that only the card country changes the field; device and language do not.
 */
export async function ensurePriceCountry(env: Env, userId: string, ip: string | null): Promise<CountryPrice> {
  const user = await env.DB.prepare("SELECT price_country, time_zone, region FROM users WHERE id=?1")
    .bind(userId)
    .first<{ price_country: string | null; time_zone: string | null; region: string | null }>();
  if (user?.price_country) return priceForCountry(user.price_country);
  const country = inferPriceCountry({ ip, timeZone: user?.time_zone, region: user?.region });
  if (country && user) {
    await env.DB.prepare("UPDATE users SET price_country=?2 WHERE id=?1 AND price_country IS NULL")
      .bind(userId, country)
      .run();
  }
  return priceForCountry(country);
}
