#!/usr/bin/env node
// Exports, encrypts and tests the restore of the encrypted file into a disposable SQLite (node:sqlite).
// Local D1 rejected statements over 100 KB (an assistant_runs row exceeds that), and the D1 dump
// is plain SQLite SQL: restoring into a full SQLite proves the whole file.
// Keeps the OpenSSL format of the historical backups (AES-256-CBC/PBKDF2 600000).
// Usage: npm run backup; npm run backup -- --verify path.sql.enc
// BACKUP_PASSPHRASE_FILE or BACKUP_PASSPHRASE; BACKUP_SECONDARY_DIR copies and verifies the second copy.
// Manual retention: keep the last ten verified backups. It never deletes previous backups.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile, readFile, copyFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, relative, basename, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { encryptBackup, decryptBackup, digestFile, removePlaintext } from "./backup-files.mjs";

const DB_NAME = "eutimea";
const TABELAS = ["users", "sources", "source_items", "completion_log", "agenda_events", "note_pages", "categories"];

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
// The PROJECT's wrangler, invoked through its .js entrypoint with the current node: `node_modules/.bin/`
// on Windows holds .cmd/.ps1 wrappers that would require a shell, and `npx -y` would pull another version.
const WRANGLER_JS = join(RAIZ, "node_modules", "wrangler", "bin", "wrangler.js");

function morre(msg, ...extras) {
  console.error(`erro: ${msg}`);
  for (const linha of extras) console.error(`      ${linha}`);
  process.exit(1);
}

/** Runs wrangler and resolves with stdout. `mostra: true` lets the output show live. */
function wrangler(args, { cwd = RAIZ, mostra = false } = {}) {
  return new Promise((resolve, reject) => {
    const filho = spawn(process.execPath, [WRANGLER_JS, ...args], {
      cwd,
      stdio: mostra ? ["inherit", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    });
    let saida = "";
    filho.stdout?.on("data", (d) => (saida += d));
    filho.stderr?.on("data", () => {}); // wrangler noise in quiet mode is irrelevant
    filho.on("error", reject);
    filho.on("close", (code) =>
      code === 0 ? resolve(saida) : reject(new Error(`wrangler ${args[0]} exited with code ${code}`)),
    );
  });
}

/**
 * Reads the passphrase from the TERMINAL without echo. When run via `npm run backup` stdin is still
 * the console, so raw mode works; when it is NOT (CI, pipe, `| tee`), there is no way to ask, so the
 * script stops HERE, before exporting anything, with instructions to pass it through the environment.
 */
function pedeSenha(pergunta) {
  return new Promise((resolve) => {
    process.stderr.write(pergunta);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    let buf = "";
    const fim = (valor) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener("data", ouve);
      process.stderr.write("\n");
      resolve(valor);
    };
    const ouve = (pedaco) => {
      for (const ch of pedaco) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return fim(buf); // Enter / Ctrl-D
        if (ch === "\u0003") {
          fim("");
          process.exit(130);
        } // Ctrl-C
        if (ch === "\u007f" || ch === "\b") {
          buf = buf.slice(0, -1);
          continue;
        }
        buf += ch;
      }
    };
    process.stdin.on("data", ouve);
  });
}

// --- 0) passphrase BEFORE the export ---
let senha = process.env.BACKUP_PASSPHRASE_FILE
  ? (await readFile(process.env.BACKUP_PASSPHRASE_FILE, "utf8")).trimEnd()
  : (process.env.BACKUP_PASSPHRASE ?? "");
if (!senha) {
  if (!process.stdin.isTTY) {
    morre(
      "no terminal to ask for the passphrase (stdin is not a console).",
      "Run it like this:  BACKUP_PASSPHRASE='your-passphrase' npm run backup",
      "Nothing was exported: there is no plaintext dump on disk.",
    );
  }
  senha = await pedeSenha("→ passphrase to encrypt the backup (BACKUP_PASSPHRASE is not set in the environment): ");
  if (!senha) {
    morre(
      "empty passphrase: the backup would be plaintext, refusing to continue.",
      "Nothing was exported: there is no plaintext dump on disk.",
    );
  }
}

const verifyOnly = process.argv[2] === "--verify";
if (process.argv.length > 2 && (!verifyOnly || !process.argv[3]))
  morre("Usage: npm run backup [-- --verify path.sql.enc]");
const destination = join(homedir(), "backups", DB_NAME);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const encrypted = verifyOnly ? resolve(process.argv[3]) : join(destination, `${DB_NAME}-${stamp}.sql.enc`);
const temporary = await mkdtemp(join(tmpdir(), "eutimea-restore-"));
const dump = join(temporary, "export.sql");
const restored = join(temporary, "restored.sql");
try {
  let originalHash;
  if (!verifyOnly) {
    await mkdir(destination, { recursive: true });
    console.log("→ exporting the remote D1 to a temporary directory…");
    await wrangler(["d1", "export", DB_NAME, "--remote", "--output", dump]);
    originalHash = await digestFile(dump);
    await encryptBackup(dump, encrypted, senha);
    await removePlaintext(dump);
  }
  await decryptBackup(encrypted, restored, senha);
  const plainHash = await digestFile(restored);
  const encryptedHash = await digestFile(encrypted);
  if (originalHash && originalHash !== plainHash) throw new Error("backup_roundtrip_mismatch");
  const previous = await readFile(`${encrypted}.json`, "utf8")
    .then(JSON.parse)
    .catch((e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
  if (previous && (previous.sha256 !== encryptedHash || previous.plainSha256 !== plainHash))
    throw new Error("backup_manifest_mismatch");
  console.log("→ restoring the encrypted file into a disposable SQLite…");
  const database = new DatabaseSync(join(temporary, "restored.sqlite"));
  const counts = {};
  try {
    database.exec(await readFile(restored, "utf8"));
    const integrity = database.prepare("PRAGMA integrity_check").get();
    if (integrity?.integrity_check !== "ok") throw new Error("backup_integrity_failed");
    for (const table of TABELAS) counts[table] = database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  } finally {
    database.close();
  }
  const manifest = JSON.stringify(
    { verifiedAt: new Date().toISOString(), sha256: encryptedHash, plainSha256: plainHash, counts },
    null,
    2,
  );
  await writeFile(`${encrypted}.json`, manifest, { mode: 0o600 });
  const secondary = process.env.BACKUP_SECONDARY_DIR;
  if (secondary) {
    const target = join(resolve(secondary), basename(encrypted));
    if (resolve(target).toLowerCase() === resolve(encrypted).toLowerCase())
      throw new Error("backup_secondary_is_primary");
    await mkdir(dirname(target), { recursive: true });
    await copyFile(encrypted, target, constants.COPYFILE_EXCL);
    if ((await digestFile(target)) !== encryptedHash) throw new Error("backup_secondary_mismatch");
    await writeFile(`${target}.json`, manifest, { mode: 0o600 });
    console.log(`✓ second copy verified: ${target}`);
  }
  console.log(`✓ encrypted file restored and tables checked: ${encrypted}`);
  if (!secondary) console.log("Second copy pending: set BACKUP_SECONDARY_DIR to another disk or storage.");
} finally {
  senha = "";
  await Promise.all([removePlaintext(dump), removePlaintext(restored)]);
  const inside = relative(resolve(tmpdir()), resolve(temporary));
  if (!inside || inside.startsWith("..") || isAbsolute(inside) || !basename(temporary).startsWith("eutimea-restore-"))
    throw new Error("unsafe_temporary_path");
  await rm(temporary, { recursive: true, force: true });
}
