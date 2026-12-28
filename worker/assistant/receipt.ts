/** What a request really wrote, as the server saw it. The final answer may cite only these dates. */
export type ReceiptEntry = { title?: string; dates: string[] };

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const TITLE_KEYS = new Set(["title", "name"]);

/** Visible title and every calendar date found in a write's arguments and its result. */
export function receiptEntry(args: unknown, result: unknown): ReceiptEntry {
  const dates = new Set<string>();
  let title: string | undefined;
  const walk = (value: unknown, depth: number) => {
    if (depth > 6 || value === null || value === undefined) return;
    if (typeof value === "string") {
      const match = ISO_DATE.exec(value);
      if (match) dates.add(match[0]);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 400)) walk(item, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (!title && TITLE_KEYS.has(key) && typeof item === "string" && item.trim()) title = item.trim().slice(0, 120);
      walk(item, depth + 1);
    }
  };
  walk(args, 0);
  walk(result, 0);
  return { ...(title ? { title } : {}), dates: [...dates].slice(0, 400) };
}

/** Month-day keys a numeric date in the text could mean ("30/10", "10/30", "2026-10-30"). */
function mentionedDates(text: string): { raw: string; keys: string[] }[] {
  const found: { raw: string; keys: string[] }[] = [];
  const pad = (value: string) => value.padStart(2, "0");
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g))
    found.push({ raw: match[0], keys: [match[2] + "-" + match[3]] });
  const stripped = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ");
  for (const match of stripped.matchAll(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/g)) {
    const [a, b] = [Number(match[1]), Number(match[2])];
    const keys = [];
    if (a >= 1 && a <= 31 && b >= 1 && b <= 12) keys.push(pad(match[2]!) + "-" + pad(match[1]!));
    if (b >= 1 && b <= 31 && a >= 1 && a <= 12) keys.push(pad(match[1]!) + "-" + pad(match[2]!));
    if (keys.length) found.push({ raw: match[0], keys });
  }
  return found;
}

/** Dates the answer cites that are neither in the receipt, nor in the person's own message, nor
 *  today/tomorrow. CONV-01 announced activities on days that did not exist in the source. */
export function datesOutsideReceipt(
  message: string,
  receipt: ReceiptEntry[],
  userText: string,
  today: string,
): string[] {
  const allowed = new Set<string>();
  for (const entry of receipt) for (const date of entry.dates) allowed.add(date.slice(5, 10));
  for (const mention of mentionedDates(userText)) mention.keys.forEach((key) => allowed.add(key));
  const base = new Date(today + "T12:00:00Z");
  for (const offset of [-1, 0, 1])
    allowed.add(new Date(base.getTime() + offset * 86_400_000).toISOString().slice(5, 10));
  return mentionedDates(message)
    .filter((mention) => !mention.keys.some((key) => allowed.has(key)))
    .map((mention) => mention.raw);
}

const HEADER: Record<string, string> = {
  pt: "Isto foi registrado:",
  en: "This was saved:",
  es: "Esto quedó registrado:",
  fr: "Voici ce qui a été enregistré :",
  it: "Ecco cosa è stato registrato:",
  de: "Das wurde gespeichert:",
};
/** An answer written from the receipt alone, when the model's own text cited something else. */
export function receiptMessage(locale: string, receipt: ReceiptEntry[]): string {
  const language = locale.slice(0, 2).toLowerCase();
  const format = (date: string) =>
    language === "en" ? date.slice(5, 7) + "/" + date.slice(8, 10) : date.slice(8, 10) + "/" + date.slice(5, 7);
  const lines = receipt
    .filter((entry) => entry.title || entry.dates.length)
    .slice(0, 30)
    .map((entry) => "- " + [entry.title, entry.dates.slice(0, 12).map(format).join(", ")].filter(Boolean).join(" · "));
  return [HEADER[language] ?? HEADER.en, ...lines].join("\n");
}
