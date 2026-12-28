// worker/founder/brcode.ts — Pix "Copia e Cola" (BR Code, EMV MPM estático) do Lote Fundador.
// Usa o código pronto (FOUNDER_PIX_BRCODE) só se ele se confere (CRC16 e valor 79.00); senão monta
// o código a partir da chave. Sem nenhum dos dois válido, a opção Pix some da página.

export const FOUNDER_PIX_AMOUNT = "79.00";

/** CRC16-CCITT (polinômio 0x1021, início 0xFFFF), 4 dígitos hexadecimais maiúsculos. */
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

/** Nome e cidade do recebedor: só ASCII maiúsculo, sem acento, no tamanho do padrão. */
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

/** Lê os campos de primeiro nível de um BR Code; null se a estrutura não fecha. */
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

/** O código pronto só vale se o CRC confere, o valor é 79.00 e ele é Pix. */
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

/** O código que a página mostra, ou null para esconder a opção Pix. */
export function founderPixPayload(env: PixEnv): string | null {
  const ready = env.FOUNDER_PIX_BRCODE?.trim();
  if (ready && validFounderBrCode(ready)) return ready;
  if (!env.FOUNDER_PIX_KEY?.trim()) return null;
  return buildStaticPix(env.FOUNDER_PIX_KEY, env.FOUNDER_PIX_NAME || "EUTIMEA", env.FOUNDER_PIX_CITY || "BRASIL");
}

export interface FounderPix {
  /** O BR Code exibido (QR e Copia e Cola). */
  payload: string;
  /** Chave lida do próprio payload (campo 26.01): nunca diverge do QR. */
  key: string;
  /** Titular lido do payload (campo 59), em caixa de nome próprio. */
  holder: string;
}

/** "MARIA EXEMPLO DA LUZ" → "Maria Exemplo da Luz"; partículas (da, de, do, dos, das, e) em minúsculas. */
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

/** Chave e titular do BR Code mostrado; null se o payload não tem os dois. */
export function pixDetails(payload: string): FounderPix | null {
  const fields = parseEmv(payload);
  const key = parseEmv(fields?.get("26") ?? "")
    ?.get("01")
    ?.trim();
  const holder = fields?.get("59")?.trim();
  if (!key || !holder) return null;
  return { payload, key, holder: properName(holder) };
}

/** O Pix que a página mostra, ou null para esconder a opção. */
export function founderPix(env: PixEnv): FounderPix | null {
  const payload = founderPixPayload(env);
  return payload ? pixDetails(payload) : null;
}
