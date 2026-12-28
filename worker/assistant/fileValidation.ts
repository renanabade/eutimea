/** Format checks are not an antivirus. Originals are private downloads, never executable assets. */
export function validAttachment(file: File, bytes: Uint8Array): boolean {
  const extension = file.name.toLowerCase().split(".").pop();
  const allowed: Record<string, string[]> = {
    "application/pdf": ["pdf"],
    "image/png": ["png"],
    "image/jpeg": ["jpg", "jpeg"],
    "image/webp": ["webp"],
    "text/plain": ["txt", "md"],
    "text/markdown": ["md"],
  };
  if (!extension || !allowed[file.type]?.includes(extension) || !bytes.length) return false;
  const starts = (...signature: number[]) => signature.every((value, i) => bytes[i] === value);
  const ascii = (start: number, end: number) => new TextDecoder("latin1").decode(bytes.slice(start, end));
  if (file.type === "image/png")
    return (
      bytes.length >= 45 &&
      starts(137, 80, 78, 71, 13, 10, 26, 10) &&
      ascii(12, 16) === "IHDR" &&
      ascii(bytes.length - 8, bytes.length - 4) === "IEND"
    );
  if (file.type === "image/jpeg")
    return bytes.length >= 4 && starts(255, 216, 255) && bytes.at(-2) === 255 && bytes.at(-1) === 217;
  if (file.type === "image/webp")
    return (
      bytes.length >= 20 &&
      ascii(0, 4) === "RIFF" &&
      ascii(8, 12) === "WEBP" &&
      new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8 === bytes.length
    );
  if (file.type === "application/pdf")
    return /^%PDF-\d\.\d/.test(ascii(0, 8)) && /%%EOF\s*$/.test(ascii(Math.max(0, bytes.length - 1024), bytes.length));
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
    return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text);
  } catch {
    return false;
  }
}
