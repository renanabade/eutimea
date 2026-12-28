#!/usr/bin/env node
// scripts/generate-rescue-key.mjs: generates THE RESCUE key pair for content encryption.
//
// WHY THIS EXISTS
// The CONTENT_KEK wraps each account's DEK. It lives in a Workers Secret and is the ONLY path
// to the encrypted content: the backup does not help, because the D1 dump holds ciphertext and
// wrapped DEKs. Losing the KEK does not lose the bytes: it loses ACCESS to them, for everyone, forever.
//
// This pair turns that unbounded risk into a bounded one. Each DEK is wrapped TWICE: once with
// the operational KEK (used on every request) and once with the PUBLIC key from here. If the
// operational one disappears, the private key from here reopens everything.
//
// WHY ASYMMETRIC, AND NOT A SECOND PASSPHRASE
// A second symmetric key would have to be in the Worker `env` to wrap new DEKs, that is, in
// the same place as the first one, exposed to the same accident. The envelope would be theater. With a pair:
// the PUBLIC key goes to the Worker (it is public, leaking it means nothing) and the PRIVATE one never
// touches Cloudflare.
//
// WHY THIS DOES NOT WEAKEN THE ENCRYPTION
// The threat model stated in docs/ENCRYPTION.md is "whoever has access to the database cannot read
// content": the complaint that started it all was opening the D1 console and reading real appointments.
// The private key is neither in D1 nor in the Worker. Whoever dumps the database still reads nothing.
//
// HOW TO RUN
//   node scripts/generate-rescue-key.mjs
// It does not touch the network, does not read or write the database, does not talk to Cloudflare. It only
// generates and prints.

import { webcrypto as crypto } from "node:crypto";

const b64 = (buf) => Buffer.from(buf).toString("base64");

// RSA-OAEP 3072/SHA-256. Choices and why:
//  • ASYMMETRIC with a single `encrypt` call: the Worker does not need to generate an ephemeral pair or
//    derive a shared secret for each DEK. ECDH would allow a 32-byte private key
//    (writable by hand), but at the cost of ECIES: ephemeral pair per wrap, KDF, two blobs to
//    store. In code that holds real people's keys, fewer moving parts are worth more than a more
//    comfortable vault.
//  • 3072 rather than 2048: this pair must stay valid as long as the content exists, and personal
//    routine content is meant to last years. 3072 is the cheap margin; the price is ~1KB more in the vault.
//  • RSA-OAEP embeds its own randomness, so the wrapped envelope carries no IV, unlike the
//    operational KEK's `eutk1.<iv>.<ct>`. Hence its own prefix, `eutr1.<ct>`.
const par = await crypto.subtle.generateKey(
  { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["encrypt", "decrypt"],
);

const publicaSpki = b64(await crypto.subtle.exportKey("spki", par.publicKey));
const privadaPkcs8 = b64(await crypto.subtle.exportKey("pkcs8", par.privateKey));

// Fingerprint: SHA-256 of the PUBLIC key, 16 hex. Appears on BOTH sides. It serves to check,
// two years from now, that the paper in the vault is the pair of the key that is live, without having to
// test the private key (which would require exposing it).
const digest = await crypto.subtle.digest("SHA-256", Buffer.from(publicaSpki, "base64"));
const impressao = Buffer.from(digest).toString("hex").slice(0, 16);

const linha = "─".repeat(78);

console.log(`
${linha}
 ENCRYPTION RESCUE KEY: eutimea
 fingerprint: ${impressao}
${linha}

1 · PUBLIC: goes into wrangler.toml, under [vars]. It is NOT a secret.

   It is public by design: it only CLOSES the envelope. It is versioned on purpose, so
   that reading the repository shows which rescue key is in force, and so that changing
   it is a visible commit, never a silent adjustment.

[vars]
CONTENT_KEK_RESCUE_PUB = "${publicaSpki}"
CONTENT_KEK_RESCUE_FP  = "${impressao}"

${linha}

2 · PRIVATE: for the vault. NEVER at Cloudflare, NEVER in the repository, NEVER in .env.

   Whoever holds this opens the content of EVERY account, if they also have a copy of the
   database. Keep it in two independent places (password manager + something offline: a
   printed sheet, a USB stick in a safe). Two places that can be lost for the SAME reason
   (two folders on one computer, two files on one drive) count as one.

   fingerprint: ${impressao}

${privadaPkcs8}

${linha}

3 · CHECK BEFORE MOVING ON

   [ ] the private key is in two independent places
   [ ] the fingerprint ${impressao} is noted next to both copies
   [ ] you can READ the offline copy (did it really print? does the USB stick mount?)
   [ ] this terminal window will be closed and the history does not keep what was printed

   A rescue key nobody knows still opens anything is a file, not a rescue. The full
   round-trip test lives in tests/, and the procedure in docs/ENCRYPTION.md: read it
   before you need it.

${linha}
`);
