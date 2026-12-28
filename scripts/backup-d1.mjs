#!/usr/bin/env node
// Exporta, cifra e testa a restauração do arquivo cifrado num SQLite descartável (node:sqlite).
// O D1 local recusava instruções acima de 100 KB (uma linha de assistant_runs passa disso), e
// o dump do D1 é SQL comum de SQLite: restaurar num SQLite completo prova o arquivo inteiro.
// Mantém o formato OpenSSL dos backups históricos (AES-256-CBC/PBKDF2 600000).
// Uso: npm run backup; npm run backup -- --verify caminho.sql.enc
// BACKUP_PASSPHRASE_FILE ou BACKUP_PASSPHRASE; BACKUP_SECONDARY_DIR copia e verifica a segunda cópia.
// Retenção manual: manter os últimos dez backups verificados. Nunca apaga backups anteriores.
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
// wrangler DO PROJETO, chamado pelo seu entrypoint .js com o node atual: `node_modules/.bin/`
// no Windows são wrappers .cmd/.ps1 que exigiriam shell, e `npx -y` puxaria outra versão.
const WRANGLER_JS = join(RAIZ, "node_modules", "wrangler", "bin", "wrangler.js");

function morre(msg, ...extras) {
  console.error(`erro: ${msg}`);
  for (const linha of extras) console.error(`      ${linha}`);
  process.exit(1);
}

/** Roda o wrangler e resolve com o stdout. `mostra: true` deixa a saída aparecer ao vivo. */
function wrangler(args, { cwd = RAIZ, mostra = false } = {}) {
  return new Promise((resolve, reject) => {
    const filho = spawn(process.execPath, [WRANGLER_JS, ...args], {
      cwd,
      stdio: mostra ? ["inherit", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    });
    let saida = "";
    filho.stdout?.on("data", (d) => (saida += d));
    filho.stderr?.on("data", () => {}); // ruído do wrangler no modo silencioso não interessa
    filho.on("error", reject);
    filho.on("close", (code) =>
      code === 0 ? resolve(saida) : reject(new Error(`wrangler ${args[0]} saiu com código ${code}`)),
    );
  });
}

/**
 * Lê a senha do TERMINAL sem ecoar. Rodando via `npm run backup` o stdin ainda é o console,
 * então dá pra usar modo raw; quando NÃO é (CI, pipe, `| tee`), não há como perguntar — aí o
 * script para AQUI, antes de exportar nada, com a instrução de passar pelo ambiente.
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

// ── 0) senha ANTES do export ────────────────────────────────────────────────────────────────
let senha = process.env.BACKUP_PASSPHRASE_FILE
  ? (await readFile(process.env.BACKUP_PASSPHRASE_FILE, "utf8")).trimEnd()
  : (process.env.BACKUP_PASSPHRASE ?? "");
if (!senha) {
  if (!process.stdin.isTTY) {
    morre(
      "sem terminal pra pedir a senha (stdin não é console).",
      "Rode assim:  BACKUP_PASSPHRASE='sua-senha' npm run backup",
      "Nada foi exportado — não há dump em claro no disco.",
    );
  }
  senha = await pedeSenha("→ senha pra cifrar o backup (BACKUP_PASSPHRASE não veio do ambiente): ");
  if (!senha) {
    morre(
      "senha vazia — o backup ficaria em claro, recusando seguir assim.",
      "Nada foi exportado — não há dump em claro no disco.",
    );
  }
}

const verifyOnly = process.argv[2] === "--verify";
if (process.argv.length > 2 && (!verifyOnly || !process.argv[3]))
  morre("Uso: npm run backup [-- --verify caminho.sql.enc]");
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
    console.log("→ exportando D1 remoto para diretório temporário…");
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
  console.log("→ restaurando o arquivo cifrado num SQLite descartável…");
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
    console.log(`✓ segunda cópia verificada: ${target}`);
  }
  console.log(`✓ arquivo cifrado restaurado e tabelas verificadas: ${encrypted}`);
  if (!secondary)
    console.log("Segunda cópia pendente: configure BACKUP_SECONDARY_DIR para outro disco ou armazenamento.");
} finally {
  senha = "";
  await Promise.all([removePlaintext(dump), removePlaintext(restored)]);
  const inside = relative(resolve(tmpdir()), resolve(temporary));
  if (!inside || inside.startsWith("..") || isAbsolute(inside) || !basename(temporary).startsWith("eutimea-restore-"))
    throw new Error("unsafe_temporary_path");
  await rm(temporary, { recursive: true, force: true });
}
