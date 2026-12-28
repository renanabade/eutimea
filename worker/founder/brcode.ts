// worker/founder/brcode.ts: Pix "Copy and Paste" code (BR Code, static EMV MPM) for the Founder Batch. Uses the
// ready-made code (FOUNDER_PIX_BRCODE) only if it checks out (CRC16 and amount 79.00); otherwise builds the code
// from the key. With neither valid, the Pix option disappears from the page.

export const FOUNDER_PIX_AMOUNT = "79.00";

/** CRC16-CCITT (polynomial 0x1021, initial value 0xFFFF), 4 uppercase hexadecimal digits. */
export function crc16(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function field(id: string, value: string): string {
  return `${id}${String(value.length).padStart(2, "0")}${value}`;
}

/** Payee name and city: uppercase ASCII only, no accents, within the standard's length. */
function plain(text: string, max: number): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

export function buildStaticPix(key: string, name: string, city: string, amount = FOUNDER_PIX_AMOUNT): string | null {
  const pixKey = key.trim();
  const merchant = plain(name, 25);
  const town = plain(city, 15);
  if (!pixKey || pixKey.length > 77 || /[^\x20-\x7e]/.test(pixKey) || !merchant || !town) return null;
  const body =
    field("00", "01") +
    field("26", field("00", "br.gov.bcb.pix") + field("01", pixKey)) +
    field("52", "0000") +
    field("53", "986") +
    field("54", amount) +
    field("58", "BR") +
    field("59", merchant) +
    field("60", town) +
    field("62", field("05", "***")) +
    "6304";
  return body + crc16(body);
}

/** Reads the top-level fields of a BR Code; null if the structure does not close. */
export function parseEmv(code: string): Map<string, string> | null {
  const fields = new Map<string, string>();
  let i = 0;
  while (i < code.length) {
    const id = code.slice(i, i + 2);
    const len = Number(code.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(id) || !/^\d{2}$/.test(code.slice(i + 2, i + 4)) || i + 4 + len > code.length) return null;
    fields.set(id, code.slice(i + 4, i + 4 + len));
    i += 4 + len;
  }
  return fields;
}

/** The ready-made code is only valid if the CRC matches, the amount is 79.00 and it is Pix. */
export function validFounderBrCode(code: string): boolean {
  const value = code.trim();
  if (value.length < 30 || value.length > 512 || /[^\x20-\x7e]/.test(value)) return false;
  const fields = parseEmv(value);
  if (!fields || fields.get("00") !== "01" || !value.endsWith(`6304${fields.get("63") ?? ""}`)) return false;
  const merchant = parseEmv(fields.get("26") ?? "");
  if (merchant?.get("00")?.toLowerCase() !== "br.gov.bcb.pix") return false;
  if (fields.get("54") !== FOUNDER_PIX_AMOUNT || fields.get("53") !== "986") return false;
  return crc16(value.slice(0, -4)) === value.slice(-4).toUpperCase();
}

export interface PixEnv {
  FOUNDER_PIX_KEY?: string;
  FOUNDER_PIX_BRCODE?: string;
  FOUNDER_PIX_NAME?: string;
  FOUNDER_PIX_CITY?: string;
}

/** The code the page shows, or null to hide the Pix option. */
export function founderPixPayload(env: PixEnv): string | null {
  const ready = env.FOUNDER_PIX_BRCODE?.trim();
  if (ready && validFounderBrCode(ready)) return ready;
  if (!env.FOUNDER_PIX_KEY?.trim()) return null;
  return buildStaticPix(env.FOUNDER_PIX_KEY, env.FOUNDER_PIX_NAME || "EUTIMEA", env.FOUNDER_PIX_CITY || "BRASIL");
}

export interface FounderPix {
  /** The displayed BR Code (QR and Copy and Paste). */
  payload: string;
  /** Key read from the payload itself (field 26.01): never diverges from the QR. */
  key: string;
  /** Holder read from the payload (field 59), in proper-name casing. */
  holder: string;
}

/** "MARIA EXEMPLO DA LUZ" → "Maria Exemplo da Luz"; particles (da, de, do, dos, das, e) in lowercase. */
function properName(value: string): string {
  return value
    .toLowerCase()
    .split(" ")
    .filter(Boolean)
    .map((word, i) =>
      i > 0 && ["da", "de", "do", "das", "dos", "e"].includes(word) ? word : word[0]!.toUpperCase() + word.slice(1),
    )
    .join(" ");
}

/** Key and holder of the shown BR Code; null if the payload lacks either. */
export function pixDetails(payload: string): FounderPix | null {
  const fields = parseEmv(payload);
  const key = parseEmv(fields?.get("26") ?? "")
    ?.get("01")
    ?.trim();
  const holder = fields?.get("59")?.trim();
  if (!key || !holder) return null;
  return { payload, key, holder: properName(holder) };
}

/** The Pix the page shows, or null to hide the option. */
export function founderPix(env: PixEnv): FounderPix | null {
  const payload = founderPixPayload(env);
  return payload ? pixDetails(payload) : null;
}
