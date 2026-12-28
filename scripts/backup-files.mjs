import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rm, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

export async function digestFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Keep compatibility with historical OpenSSL backups. Round-trip verification detects
// corruption before this file is considered a usable backup; store the manifest separately.
export async function encryptBackup(input, output, password) {
  const salt = randomBytes(8);
  const material = pbkdf2Sync(password, salt, 600000, 48, "sha256");
  try {
    const stream = createWriteStream(output, { flags: "wx", mode: 0o600 });
    stream.write(Buffer.concat([Buffer.from("Salted__"), salt]));
    await pipeline(
      createReadStream(input),
      createCipheriv("aes-256-cbc", material.subarray(0, 32), material.subarray(32)),
      stream,
    );
  } finally {
    material.fill(0);
  }
}

export async function decryptBackup(input, output, password) {
  const handle = await open(input, "r");
  const header = Buffer.alloc(16);
  try {
    await handle.read(header, 0, 16, 0);
  } finally {
    await handle.close();
  }
  if (header.subarray(0, 8).toString() !== "Salted__") throw new Error("backup_format_invalid");
  const material = pbkdf2Sync(password, header.subarray(8), 600000, 48, "sha256");
  try {
    await pipeline(
      createReadStream(input, { start: 16 }),
      createDecipheriv("aes-256-cbc", material.subarray(0, 32), material.subarray(32)),
      createWriteStream(output, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    await removePlaintext(output);
    throw error;
  } finally {
    material.fill(0);
  }
}

export async function removePlaintext(path) {
  const size = await stat(path)
    .then((s) => s.size)
    .catch((e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
  if (size === null) return;
  const handle = await open(path, "r+");
  try {
    const block = randomBytes(Math.min(size, 1024 * 1024));
    for (let pos = 0; pos < size; pos += block.length)
      await handle.write(block, 0, Math.min(block.length, size - pos), pos);
    await handle.sync();
  } finally {
    await handle.close();
    await rm(path, { force: true });
  }
}
