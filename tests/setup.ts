// Vitest setup: runs before the tests (environment: "node"). The Cloudflare Worker exposes `crypto` (Web Crypto) as
// a GLOBAL; vitest's node env does not, so unit tests that import worker code directly (e.g. auth/password) broke
// with "crypto is not defined". Here we plug Node's webcrypto in as that global, without touching production code,
// which keeps using the global just like the real runtime.
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}
