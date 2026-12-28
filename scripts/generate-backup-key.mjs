#!/usr/bin/env node
// scripts/generate-backup-key.mjs: generates the key pair for the sealed backup (scripts/backup-sealed.mjs).
//
// The PUBLIC key goes to GitHub (repository variable BACKUP_PUBLIC_KEY): with it CI seals the
// daily backup and cannot open it. The PRIVATE key goes to the password manager and to paper,
// and never to the repository, CI or Cloudflare. Without it, no sealed backup opens.
//
// It touches neither the network nor the database. It only generates and prints. Run it in your own terminal, not
// into a log.

import { generateKeyPairSync } from "node:crypto";
import { fingerprint } from "./backup-sealed.mjs";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 3072,
  publicKeyEncoding: { type: "spki", format: "der" },
  privateKeyEncoding: { type: "pkcs8", format: "der" },
});
const spki = publicKey.toString("base64"),
  pkcs8 = privateKey.toString("base64");
const line = "─".repeat(78);

console.log(`
${line}
BACKUP PUBLIC KEY  (fingerprint ${fingerprint(spki)})
→ GitHub: Settings → Secrets and variables → Actions → Variables → BACKUP_PUBLIC_KEY
${line}
${spki}

${line}
BACKUP PRIVATE KEY  (fingerprint ${fingerprint(spki)})
→ Password manager + paper copy. Never in the repository, in CI or at Cloudflare.
→ To open a backup: save it to a file of yours and use BACKUP_PRIVATE_KEY_FILE=<file>.
${line}
${pkcs8}
${line}
`);
