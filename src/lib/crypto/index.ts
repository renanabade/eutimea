// src/lib/crypto: encryption at rest, phase 1 (notes). PURE module: WebCrypto only, zero dependencies, zero DOM.
// The next PRs (key session, recovery code ceremony, migration) connect this to the app. Full plan from the
// 2026-07-26 design discussion.

export { EutCryptoError } from "./bytes";
export { PBKDF2_ITER, type KdfParams } from "./kdf";
export { generateRecoveryCode, normalizeRecoveryCode, recoveryCodeToBytes } from "./recovery";
export {
  type KeyEnvelope,
  generateMasterKeyBytes,
  wrapMasterKey,
  unwrapMasterKey,
  importAesKey,
  wrapScopeKey,
  unwrapScopeKey,
  encryptField,
  decryptField,
  isEncryptedField,
} from "./envelope";
