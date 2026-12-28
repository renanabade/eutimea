#!/usr/bin/env node
// scripts/backup-sealed.mjs — backup do D1 que se cifra sem senha e só abre com a chave privada.
//
// POR QUE ASSIMÉTRICO
// O backup antigo (backup-d1.mjs) cifra com uma senha, e a senha precisa estar onde o backup roda.
// Aqui quem roda (o CI, todo dia) só conhece a chave PÚBLICA: consegue selar, nunca abrir. A
// privada fica no gerenciador de senhas e em papel, como a chave de resgate da KEK. Vazar o
// token do CI, o artifact ou o bucket não entrega o conteúdo.
//
// FORMATO (eutb1)
//   linha 1: "eutb1"
//   linha 2: JSON { fp, wrapped_key, iv, sha256, bytes, created_at }
//   resto:   AES-256-GCM(gzip(dump.sql)) com a tag de 16 bytes no fim
// A chave AES é aleatória por backup e vai embrulhada por RSA-OAEP-3072/SHA-256. O cabeçalho
// inteiro entra como AAD: trocar a impressão, a data ou o hash invalida a decifra.
//
// USO
//   node scripts/backup-sealed.mjs export <pasta>      # CI: exporta, verifica, sela (BACKUP_PUBLIC_KEY)
//   node scripts/backup-sealed.mjs open <arquivo.eutb> <saida.sql>   # você: BACKUP_PRIVATE_KEY_FILE
// O export só lê a produção (`d1 export`). O open não toca em rede nenhuma.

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
/** Impressão da chave pública: SHA-256 do SPKI, 16 hex. Confere par sem expor a privada. */
export function fingerprint(spkiB64) {
  return createHash("sha256").update(Buffer.from(spkiB64.trim(), "base64")).digest("hex").slice(0, 16);
}

/** Sela o SQL do dump para a chave pública. Devolve o arquivo inteiro. */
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

/** Abre um arquivo selado com a chave privada e confere tamanho e hash. Devolve o SQL. */
export function openBackup(file, pkcs8B64) {
  const first = file.indexOf(0x0a),
    second = file.indexOf(0x0a, first + 1);
  if (first < 0 || second < 0 || file.subarray(0, first).toString("utf8") !== MAGIC)
    throw new Error("não é um backup eutb1");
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
    throw new Error("conteúdo não confere com o cabeçalho");
  }
  return { sql: plain.toString("utf8"), header };
}

/** Restaura o SQL num SQLite descartável e devolve as contagens por tabela (falha se corrompido). */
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
      throw new Error("a importação deixou foreign_keys desligado");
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
  if (!spki?.trim()) throw new Error("BACKUP_PUBLIC_KEY ausente (SPKI base64 da chave pública do backup)");
  const recipient = publicKey(spki);
  if (recipient.asymmetricKeyType !== "rsa" || recipient.asymmetricKeyDetails.modulusLength < 3072) {
    throw new Error("BACKUP_PUBLIC_KEY deve ser uma chave RSA de pelo menos 3072 bits");
  }
  const temp = mkdtempSync(join(tmpdir(), "eutimea-backup-"));
  try {
    const dump = join(temp, "dump.sql");
    exportDump(dump);
    const sql = readFileSync(dump, "utf8");
    const counts = verifySql(sql);
    if (Object.keys(counts).length === 0) throw new Error("export do D1 sem tabelas");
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
    console.log(`✓ ${name}: ${Object.keys(counts).length} tabelas verificadas, selado para ${fingerprint(spki)}`);
  } finally {
    // O dump em claro some em qualquer saída.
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
    throw new Error("A cópia recuperada do GitHub não confere.");
  }
  return id;
}

function openToFile(input, output) {
  const keyFile = process.env.BACKUP_PRIVATE_KEY_FILE;
  if (!keyFile) throw new Error("BACKUP_PRIVATE_KEY_FILE ausente (arquivo com a chave privada PKCS8 base64)");
  const { sql, header } = openBackup(readFileSync(input), readFileSync(keyFile, "utf8"));
  const counts = verifySql(sql);
  writeFileSync(output, sql, { mode: 0o600, flag: "wx" });
  console.log(`✓ aberto (${header.created_at}): ${Object.keys(counts).length} tabelas íntegras → ${output}`);
  console.log("  Este arquivo tem dados reais em claro. Apague quando terminar.");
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
        "uso: backup-sealed.mjs export <pasta> | open <arquivo.eutb> <saida.sql> | verify-artifact <original> <recuperado>",
      );
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
