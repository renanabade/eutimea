#!/usr/bin/env node
// scripts/gerar-chave-backup.mjs — gera o par de chaves do backup selado (scripts/backup-sealed.mjs).
//
// A PÚBLICA vai para o GitHub (variável BACKUP_PUBLIC_KEY do repositório): com ela o CI sela o
// backup diário e não consegue abri-lo. A PRIVADA vai para o gerenciador de senhas e para papel,
// e nunca para o repositório, o CI ou a Cloudflare. Sem ela, nenhum backup selado abre.
//
// Não toca na rede nem no banco. Só gera e imprime. Rode num terminal seu, não num log.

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
CHAVE PÚBLICA DO BACKUP  (impressão ${fingerprint(spki)})
→ GitHub: Settings → Secrets and variables → Actions → Variables → BACKUP_PUBLIC_KEY
${line}
${spki}

${line}
CHAVE PRIVADA DO BACKUP  (impressão ${fingerprint(spki)})
→ Gerenciador de senhas + cópia em papel. Nunca no repositório, no CI ou na Cloudflare.
→ Para abrir um backup: salve num arquivo seu e use BACKUP_PRIVATE_KEY_FILE=<arquivo>.
${line}
${pkcs8}
${line}
`);
