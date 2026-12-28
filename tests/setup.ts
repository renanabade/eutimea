// Setup do vitest — roda antes dos testes (environment: "node").
// O Cloudflare Worker expõe `crypto` (Web Crypto) como GLOBAL; o node-env do vitest não,
// então unit-tests que importam o código do worker direto (ex.: auth/password) quebravam com
// "crypto is not defined". Aqui plugamos o webcrypto do Node como esse global — sem tocar no
// código de produção, que continua usando o global igual ao runtime real.
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}
