import type { Env } from "../env";
import { inferPriceCountry, priceForCountry, type CountryPrice } from "../../shared/pricing";

/** País do IP segundo a Cloudflare; `XX`/`T1`/ausente viram undefined em `inferPriceCountry`. */
export const ipCountry = (header: (name: string) => string | undefined) => header("CF-IPCountry") ?? null;

/** Fixa o país de preço da conta na primeira vez (cadastro ou conta anterior ao #67) e devolve o
 *  preço. Depois disso só o país do cartão muda o campo; o aparelho e o idioma não. */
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
