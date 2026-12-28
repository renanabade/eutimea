// Preserves the AAD (table, ID, field) and rewrites a row's encrypted fields together.
import { getOrCreateDek, decryptField, encryptField } from "../lib/contentCrypto";
import type { Env } from "../env";

export const T_SUB = "finance_subscriptions";
export const T_BOOK = "finance_books";
export const T_ACC = "finance_accounts";
export const T_TX = "finance_transactions";
export const CIFRADOS = {
  [T_SUB]: ["name", "card_label", "note"],
  [T_BOOK]: ["name"],
  [T_ACC]: ["name", "institution"],
  [T_TX]: ["party", "note"],
} as const;

type Tabela = keyof typeof CIFRADOS;
type Campo = (typeof CIFRADOS)[Tabela][number];
type LinhaCifrada = { id: string; user_id: string; enc: number } & Partial<
  Record<Campo | `${Campo}_enc`, string | null>
>;

export async function abrir(
  db: D1Database,
  env: Env,
  tabela: Tabela,
  r: LinhaCifrada,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let dek: CryptoKey | null | undefined;
  for (const campo of CIFRADOS[tabela]) {
    const cifrado = r[`${campo}_enc`];
    if (r.enc !== 1 || !cifrado) {
      out[campo] = r[campo] ?? "";
      continue;
    }
    if (dek === undefined) dek = await getOrCreateDek(db, env, r.user_id);
    out[campo] = dek ? await decryptField(cifrado, dek, tabela, r.id, campo) : (r[campo] ?? "");
  }
  return out;
}

export async function fechar(
  db: D1Database,
  env: Env,
  tabela: Tabela,
  userId: string,
  id: string,
  valores: Record<string, string>,
): Promise<{ claro: Record<string, string>; cifra: Record<string, string | null>; enc: number }> {
  const dek = await getOrCreateDek(db, env, userId);
  const claro: Record<string, string> = {};
  const cifra: Record<string, string | null> = {};
  for (const campo of CIFRADOS[tabela]) {
    const v = valores[campo] ?? "";
    if (!dek) {
      claro[campo] = v;
      cifra[campo] = null;
      continue;
    }
    claro[campo] = "";
    cifra[campo] = await encryptField(v, dek, tabela, id, campo);
  }
  return { claro, cifra, enc: dek ? 1 : 0 };
}
