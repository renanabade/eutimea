#!/usr/bin/env node
// scripts/backup-sealed.mjs: a D1 backup that encrypts itself without a passphrase and opens only with the private
// key.
//
// WHY ASYMMETRIC
// The old backup (backup-d1.mjs) encrypts with a passphrase, and the passphrase has to be wherever the backup runs.
// Here whoever runs it (CI, daily) knows only the PUBLIC key: it can seal, never open. The
// private one stays in the password manager and on paper, like the KEK rescue key. Leaking the
// CI token, the artifact or the bucket does not expose the content.
//
// FORMAT (eutb1)
//   line 1: "eutb1"
//   line 2: JSON { fp, wrapped_key, iv, sha256, bytes, created_at }
//   rest: AES-256-GCM(gzip(dump.sql)) with the 16-byte tag at the end
// The AES key is random per backup and is wrapped with RSA-OAEP-3072/SHA-256. The whole header
// goes in as AAD: changing the fingerprint, the date or the hash invalidates decryption.
//
// USAGE
//   node scripts/backup-sealed.mjs export <folder> # CI: exports, verifies, seals (BACKUP_PUBLIC_KEY)
//   node scripts/backup-sealed.mjs open <file.eutb> <out.sql> # you: BACKUP_PRIVATE_KEY_FILE
// Export only reads production (`d1 export`). Open touches no network at all.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  constants,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const MAGIC = "eutb1";

const publicKey = (spkiB64) =>
  createPublicKey({ key: Buffer.from(spkiB64.trim(), "base64"), format: "der", type: "spki" });
const privateKey = (pkcs8B64) =>
  createPrivateKey({ key: Buffer.from(pkcs8B64.trim(), "base64"), format: "der", type: "pkcs8" });
/** Public key fingerprint: SHA-256 of the SPKI, 16 hex. Checks the pair without exposing the private key. */
export function fingerprint(spkiB64) {
  return createHash("sha256").update(Buffer.from(spkiB64.trim(), "base64")).digest("hex").slice(0, 16);
}

/** Seals the dump SQL to the public key. Returns the whole file. */
export function sealBackup(sql, spkiB64, createdAt = new Date().toISOString()) {
  const plain = Buffer.from(sql, "utf8");
  const key = randomBytes(32),
    iv = randomBytes(12);
  const header = JSON.stringify({
    fp: fingerprint(spkiB64),
    wrapped_key: publicEncrypt(
      { key: publicKey(spkiB64), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      key,
    ).toString("base64"),
    iv: iv.toString("base64"),
    sha256: createHash("sha256").update(plain).digest("hex"),
    bytes: plain.length,
    created_at: createdAt,
  });
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(header, "utf8"));
  const body = Buffer.concat([cipher.update(gzipSync(plain)), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([Buffer.from(`${MAGIC}\n${header}\n`, "utf8"), body]);
}

/** Opens a sealed file with the private key and checks size and hash. Returns the SQL. */
export function openBackup(file, pkcs8B64) {
  const first = file.indexOf(0x0a),
    second = file.indexOf(0x0a, first + 1);
  if (first < 0 || second < 0 || file.subarray(0, first).toString("utf8") !== MAGIC)
    throw new Error("not an eutb1 backup");
  const headerText = file.subarray(first + 1, second).toString("utf8");
  const header = JSON.parse(headerText);
  const key = privateDecrypt(
    { key: privateKey(pkcs8B64), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(header.wrapped_key, "base64"),
  );
  const body = file.subarray(second + 1);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64"));
  decipher.setAAD(Buffer.from(headerText, "utf8"));
  decipher.setAuthTag(body.subarray(body.length - 16));
  const plain = gunzipSync(Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]));
  if (plain.length !== header.bytes || createHash("sha256").update(plain).digest("hex") !== header.sha256) {
    throw new Error("content does not match the header");
  }
  return { sql: plain.toString("utf8"), header };
}

/** Restores the SQL into a disposable SQLite and returns the per-table counts (fails if corrupted). */
export function verifySql(sql) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=OFF");
    try {
      db.exec(sql);
    } finally {
      db.exec("PRAGMA foreign_keys=ON");
    }
    if (db.prepare("PRAGMA foreign_keys").get().foreign_keys !== 1) {
      throw new Error("the import left foreign_keys turned off");
    }
    if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("foreign_key_check falhou");
    const integrity = db.prepare("PRAGMA integrity_check").get();
    if (Object.values(integrity)[0] !== "ok") throw new Error("integrity_check falhou");
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all();
    return Object.fromEntries(
      tables.map(({ name }) => [name, db.prepare(`SELECT COUNT(*) n FROM "${name.replace(/"/g, '""')}"`).get().n]),
    );
  } finally {
    db.close();
  }
}

function dumpProduction(dump) {
  const require = createRequire(import.meta.url);
  const wrangler = join(dirname(require.resolve("wrangler/package.json")), "bin", "wrangler.js");
  try {
    execFileSync(process.execPath, [wrangler, "d1", "export", "eutimea", "--remote", `--output=${dump}`], {
      stdio: "ignore",
    });
  } catch {
    throw new Error("export do D1 falhou");
  }
}

export function exportBackup(outDir, spki, exportDump = dumpProduction) {
  if (!spki?.trim()) throw new Error("BACKUP_PUBLIC_KEY is missing (base64 SPKI of the backup public key)");
  const recipient = publicKey(spki);
  if (recipient.asymmetricKeyType !== "rsa" || recipient.asymmetricKeyDetails.modulusLength < 3072) {
    throw new Error("BACKUP_PUBLIC_KEY must be an RSA key of at least 3072 bits");
  }
  const temp = mkdtempSync(join(tmpdir(), "eutimea-backup-"));
  try {
    const dump = join(temp, "dump.sql");
    exportDump(dump);
    const sql = readFileSync(dump, "utf8");
    const counts = verifySql(sql);
    if (Object.keys(counts).length === 0) throw new Error("D1 export has no tables");
    const createdAt = new Date().toISOString(),
      stamp = createdAt.replace(/[:.]/g, "-");
    const sealed = sealBackup(sql, spki, createdAt);
    mkdirSync(outDir, { recursive: true });
    const name = `eutimea-${stamp}.eutb`;
    writeFileSync(join(outDir, name), sealed);
    writeFileSync(
      join(outDir, `${name}.json`),
      JSON.stringify(
        {
          file: name,
          fp: fingerprint(spki),
          created_at: createdAt,
          sealed_sha256: createHash("sha256").update(sealed).digest("hex"),
          tables: Object.keys(counts).length,
          rows: Object.values(counts).reduce((a, b) => a + b, 0),
        },
        null,
        2,
      ),
    );
    console.log(`✓ ${name}: ${Object.keys(counts).length} tables checked, sealed for ${fingerprint(spki)}`);
  } finally {
    // The plaintext dump is removed on every exit path.
    rmSync(temp, { recursive: true, force: true });
  }
}

function verifyArtifact(original, retrieved) {
  const id = process.env.ARTIFACT_ID;
  const files = readdirSync(original).sort();
  if (
    !/^[1-9][0-9]*$/.test(id ?? "") ||
    files.length !== 2 ||
    !files[0].endsWith(".eutb") ||
    files[1] !== `${files[0]}.json` ||
    readdirSync(retrieved).sort().join("\n") !== files.join("\n") ||
    !files.every((file) => {
      const expected = readFileSync(join(original, file));
      return expected.length > 0 && expected.equals(readFileSync(join(retrieved, file)));
    })
  ) {
    throw new Error("The copy recovered from GitHub does not match.");
  }
  return id;
}

function openToFile(input, output) {
  const keyFile = process.env.BACKUP_PRIVATE_KEY_FILE;
  if (!keyFile) throw new Error("BACKUP_PRIVATE_KEY_FILE is missing (file with the base64 PKCS8 private key)");
  const { sql, header } = openBackup(readFileSync(input), readFileSync(keyFile, "utf8"));
  const counts = verifySql(sql);
  writeFileSync(output, sql, { mode: 0o600, flag: "wx" });
  console.log(`✓ opened (${header.created_at}): ${Object.keys(counts).length} tables intact → ${output}`);
  console.log("  This file holds real data in plaintext. Delete it when you are done.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, a, b] = process.argv.slice(2);
  try {
    if (command === "export" && a) exportBackup(a, process.env.BACKUP_PUBLIC_KEY);
    else if (command === "open" && a && b) openToFile(a, b);
    else if (command === "verify-artifact" && a && b) {
      const id = verifyArtifact(a, b);
      console.log(`Backup selado verificado no GitHub (artefato ${id}).`);
    } else
      throw new Error(
        "usage: backup-sealed.mjs export <folder> | open <file.eutb> <output.sql> | verify-artifact <original> <recovered>",
      );
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
