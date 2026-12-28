// src/lib/crypto — cifra em repouso, fase 1 (notas). Módulo PURO: WebCrypto só, zero
// dependência, zero DOM. Quem liga isso ao app são os PRs seguintes (sessão de chave,
// cerimônia do recovery code, migração). Plano completo na conversa da mesa 2026-07-26.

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
