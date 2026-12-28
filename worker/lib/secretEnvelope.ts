const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesFromBase64(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function base64Url(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function keyFrom(value: string): Promise<CryptoKey> {
  const bytes = bytesFromBase64(value);
  if (bytes.byteLength !== 32) throw new Error("invalid_secret_kek");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealSecret(value: string, keyValue: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(keyValue), encoder.encode(value)),
  );
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv);
  out.set(cipher, iv.length);
  return `v1.${base64Url(out)}`;
}

export async function openSecret(envelope: string, keyValue: string): Promise<string> {
  const [version, encoded] = envelope.split(".", 2);
  if (version !== "v1" || !encoded) throw new Error("invalid_secret_envelope");
  const bytes = bytesFromBase64(encoded);
  if (bytes.length < 29) throw new Error("invalid_secret_envelope");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12) },
    await keyFrom(keyValue),
    bytes.slice(12),
  );
  return decoder.decode(plain);
}
