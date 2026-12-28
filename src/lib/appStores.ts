// Links das lojas. Quando um app for aprovado, cole o link em `url` e publique: a landing e a
// página /app trocam o aviso de data pelo botão da loja. Sem link, mostram "a partir de <from>";
// passada a data e ainda sem link, mostram "em breve" em vez de uma data vencida.
export type StorePlatform = "ios" | "android";

export const APP_STORES: Record<StorePlatform, { url: string; from: string }> = {
  ios: { url: "https://apps.apple.com/app/id6820657927", from: "2026-10-17" },
  android: { url: "https://play.google.com/store/apps/details?id=com.eutimea", from: "2026-10-20" },
};

export type StoreState = { kind: "link"; url: string } | { kind: "date"; from: Date } | { kind: "soon" };

export function storeState(platform: StorePlatform, now = new Date()): StoreState {
  const { url, from } = APP_STORES[platform];
  if (url) return { kind: "link", url };
  const [y, m, d] = from.split("-").map(Number);
  const day = new Date(y!, m! - 1, d!);
  return now < day ? { kind: "date", from: day } : { kind: "soon" };
}
