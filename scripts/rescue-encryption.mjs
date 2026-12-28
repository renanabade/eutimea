#!/usr/bin/env node
// scripts/rescue-encryption.mjs: the bad day. The operational CONTENT_KEK was lost; this script uses the
// PRIVATE key from the vault to reopen the DEKs and reseal them with a new KEK.
//
// DESIGNED TO WORK WHEN NOTHING ELSE IS WORKING:
// plain Node, zero npm dependencies, no network required. It reads two files and writes SQL to
// standard output. It does not talk to Cloudflare, does not need `wrangler login`, does not need the
// Worker to be up. If this repository disappears, the procedure fits in this file's header.
//
//
// PROCEDURE
//
// 1 · Export the keys (the CONTENT is not needed, only the keys table):
//
//       npx wrangler d1 execute eutimea --remote --json \
//         --command "SELECT id, wrapped_key_rescue, rescue_fp FROM content_keys" > keys.json
//
//    No access to Cloudflare? A backup dump works: open the .eutb with
//    `node scripts/backup-sealed.mjs open`, or decrypt the .enc with `decryptBackup` from
//    scripts/backup-files.mjs, and extract the same columns.
//
// 2 · Bring the private key from the vault into a file. Check the fingerprint BEFORE:
//    it is noted next to the key and is printed by this script in step 3.
//
// 3 · Run:
//
//       node scripts/rescue-encryption.mjs --private-key=private-key.txt --keys=keys.json > rescue.sql
//
//    The SQL goes to `rescue.sql`. The NEW KEK is printed to STANDARD ERROR, on purpose: that way it
//    does not end up inside the redirected file, which is the only one you will want to handle later.
//
// 4 · Put the new KEK live BEFORE applying the SQL:
//
//       npx wrangler secret put CONTENT_KEK (paste the new key)
//
// 5 · Apply the SQL:
//
//       npx wrangler d1 execute eutimea --remote --file=rescue.sql
//
// 6 · Confirm, and only then relax:
//
//       npx wrangler d1 execute eutimea --remote --command \
//         "SELECT kek_version, COUNT(*) FROM content_keys GROUP BY kek_version"
//       # open the app and READ a note. "The SQL applied" is not proof; reading is.
// 7 · Delete `private-key.txt`, `keys.json` and `rescue.sql` from the machine. The private key goes
//    back to the vault: it remains the rescue for the NEXT bad day, and this procedure does not use it up.
//
//
// WHAT THIS SCRIPT DOES NOT DO, ON PURPOSE
//   • it does not decrypt content: it handles KEYS, never anyone's text;
//   • it does not talk to Cloudflare: you apply the SQL yourself, watching;
//   • it deletes nothing: the UPDATE replaces `wrapped_key` and the rescue envelope stays intact;
//   • it does not use up the rescue key: it works again, and again.
//
// The full round-trip of this path is proven in tests/kekRescue.test.ts. If that test is
// deleted, this script becomes just a promise.

import { readFileSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";

const arg = (nome) => {
  const achado = process.argv.find((a) => a.startsWith(`--${nome}=`));
  return achado ? achado.slice(nome.length + 3) : null;
};

const caminhoPrivada = arg("private-key");
const caminhoChaves = arg("keys");
if (!caminhoPrivada || !caminhoChaves) {
  console.error("usage: node scripts/rescue-encryption.mjs --private-key=<file> --keys=<file.json>");
  console.error("       (the header of this file has the full procedure, step by step)");
  process.exit(1);
}

const b64 = (buf) => Buffer.from(buf).toString("base64");
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const deB64u = (s) => Buffer.from(s, "base64url");

// --- the private key ---
// Accepts the raw blob (as generate-rescue-key.mjs prints it) or pasted with PEM/line breaks:
// on a bad day nobody should have to fight formatting.
const bruto = readFileSync(caminhoPrivada, "utf8")
  .replace(/-----[A-Z ]+-----/g, "")
  .replace(/\s+/g, "");
let privada;
try {
  privada = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(bruto, "base64"),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"],
  );
} catch (e) {
  console.error(`\n✗ the private key could not be imported: ${e.message}`);
  console.error("  check that the file has the full blob from generate-rescue-key.mjs.\n");
  process.exit(1);
}

// --- the wrapped keys ---
const cru = JSON.parse(readFileSync(caminhoChaves, "utf8"));
// `wrangler --json` returns [{ results: [...] }]; a bare array also works.
const linhas = Array.isArray(cru) ? (cru[0]?.results ?? cru) : (cru.results ?? cru.rows ?? []);
if (!Array.isArray(linhas) || linhas.length === 0) {
  console.error("\n✗ no content_keys row in the keys file.\n");
  process.exit(1);
}

// ── a KEK nova ─────────────────────────────────────────────────────────────────────────────
const kekNova = crypto.getRandomValues(new Uint8Array(32));
const kekNovaB64 = b64(kekNova);
const kekCrypto = await crypto.subtle.importKey("raw", kekNova, { name: "AES-GCM" }, false, ["encrypt"]);

// ── o resgate ──────────────────────────────────────────────────────────────────────────────
const escapa = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sql = [];
let abertas = 0;
let semResgate = 0;
const falhas = [];
const impressoes = new Set();

for (const linha of linhas) {
  const envelope = linha.wrapped_key_rescue;
  if (!envelope) {
    // row the backfill never reached. Not an error of this script; it is an earlier gap, and
    // hiding it would be the worst possible service today.
    semResgate++;
    continue;
  }
  if (linha.rescue_fp) impressoes.add(linha.rescue_fp);

  const [prefixo, ct] = String(envelope).split(".");
  if (prefixo !== "eutr1") {
    falhas.push(`${linha.id}: format ${prefixo}`);
    continue;
  }

  let dek;
  try {
    dek = new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privada, deB64u(ct)));
  } catch {
    falhas.push(`${linha.id}: the private key did not open it (wrong pair?)`);
    continue;
  }

  // reseals in the operational format: eutk1.<iv>.<ct>, AES-GCM. Identical to worker/lib/contentCrypto.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const novo = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kekCrypto, dek));
  dek.fill(0); // the plaintext DEK does not survive this loop iteration

  sql.push(
    `UPDATE content_keys SET wrapped_key = ${escapa(`eutk1.${b64u(iv)}.${b64u(novo)}`)}, ` +
      `kek_version = kek_version + 1 WHERE id = ${escapa(linha.id)};`,
  );
  abertas++;
}

process.stdout.write(
  `-- eutimea encryption rescue: ${abertas} key(s) rewrapped\n` +
    `-- The NEW KEK was printed to standard error. Put it live BEFORE applying this file.\n` +
    `-- Applying it without the new key in the Worker leaves the app unable to open anything.\n\n` +
    sql.join("\n") +
    "\n",
);

const linha = "─".repeat(78);
console.error(`
${linha}
 RESCUE: ${abertas} of ${linhas.length} key(s) reopened
${linha}
 fingerprint(s) in the rows: ${[...impressoes].join(", ") || "(none recorded)"}
${semResgate > 0 ? ` ⚠ ${semResgate} row(s) WITHOUT a rescue envelope: the backfill never reached them.\n   Those accounts depend on the old KEK. If it exists anywhere, use it for them.\n` : ""}${falhas.length > 0 ? ` ✗ ${falhas.length} failure(s):\n${falhas.map((f) => `   ${f}`).join("\n")}\n` : ""}
 NEW KEK (step 4: \`npx wrangler secret put CONTENT_KEK\`):

   ${kekNovaB64}

 The order matters: the new key goes live BEFORE the SQL. The other way round leaves the
 app with rows no live key can open.

 And step 6 is not "the SQL applied": it is OPENING THE APP AND READING A NOTE.
${linha}
`);
