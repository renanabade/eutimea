// src/lib/crypto/session.ts: the KEY SESSION: unlocks the MK once (login, or someday a reload via device.ts) and
// lives in memory while the tab is open. No component actually calls this yet in this PR (no new UI): it is the
// plumbing the following PRs (2+, encrypting the Notebook) will consume via getScopeKey().
//
// The MK NEVER leaves this module in plaintext: consumers receive only the CryptoKey (non-extractable) or, in the
// case of getScopeKey, the ready-to-use scope key. The raw MK bytes stay in a private closure only for one
// operation that NEEDS them (re-wrapping on password change: wrapMasterKey works with bytes, not CryptoKey): it is
// not an exception to the "never leaves" rule, it is the same process memory the CryptoKey already lives in; the
// real protection (non-extractable key + device.ts) is about what SURVIVES a reload/exfiltration, not about "no
// byte of the MK exists in the JS heap", which is not achievable in any browser.

import { api } from "@/lib/api";
import { EutCryptoError } from "./bytes";
import { importAesKey, unwrapMasterKey, unwrapScopeKey, wrapMasterKey, type KeyEnvelope } from "./envelope";
import { loadMasterKey, saveMasterKey } from "./device";

interface KeysResponse {
  keys: { mk_wrapped_pw: string | null; mk_wrapped_rc: string | null; enc_state: string; key_version: number };
  scopes: Record<string, string>;
}

let masterKey: CryptoKey | null = null;
let masterKeyBytes: Uint8Array | null = null; // only for re-wrapping on password change; cleared on lock()
const scopeCache = new Map<string, CryptoKey>();

export function isUnlocked(): boolean {
  return masterKey !== null;
}

/**
 * The MK as a non-extractable CryptoKey: this is what any content encryption operation uses
 * (encryptField/decryptField still receive the SCOPE key, not this one; the MK only wraps scope keys). `null` =
 * session locked (account without encryption, or not unlocked yet).
 */
export function getMasterKey(): CryptoKey | null {
  return masterKey;
}

/**
 * Forgets the MK and everything that came from it. Does not touch what is saved in device.ts: whoever wants to
 * erase the device too also calls clearDevice() (out of scope of this PR: no logout wiring yet).
 */
export function lock(): void {
  masterKey = null;
  masterKeyBytes = null;
  scopeCache.clear();
}

async function adoptMasterKey(bytes: Uint8Array, persist: boolean): Promise<void> {
  masterKeyBytes = bytes;
  masterKey = await importAesKey(bytes, false);
  scopeCache.clear();
  if (persist) await saveMasterKey(bytes); // best-effort: device.ts never throws
}

/**
 * Unlocks the MK with the PASSWORD (the login path). `false` covers "account without encryption" (enc_state 'off')
 * and "wrong password/corrupted envelope" alike: the caller should never treat this as a fatal error: failing here
 * must NEVER block login (the account opens; only encrypted content stays locked until unlocked again).
 */
export async function unlockWithPassword(password: string): Promise<boolean> {
  try {
    const { keys } = await api.get<KeysResponse>("/keys");
    if (keys.enc_state === "off" || !keys.mk_wrapped_pw) return false;
    const envelope = JSON.parse(keys.mk_wrapped_pw) as KeyEnvelope;
    const bytes = await unwrapMasterKey(envelope, { password });
    await adoptMasterKey(bytes, true);
    return true;
  } catch (e) {
    if (e instanceof EutCryptoError) return false; // wrong password / bad envelope: not a bug
    return false; // network/server unavailable: same: login already happened, not the time to throw
  }
}

/**
 * Rehydrates the MK from what was saved on the device (device.ts), without asking for the password: the "survives a
 * reload" path. NOT yet called at app boot in this PR (that is product wiring: the "unlock screen" of failure #5 of
 * CHECKLIST_CIFRA, left for a future PR); the module already supports it for when it is turned on.
 */
export async function tryResumeFromDevice(): Promise<boolean> {
  const bytes = await loadMasterKey();
  if (!bytes) return false;
  await adoptMasterKey(bytes, false); // already came from the device: no need to save again
  return true;
}

/**
 * Re-wraps the MK with the NEW password: what the password change in Settings sends along in the same request
 * (`mk_wrapped_pw`). `null` = session locked (nothing to re-wrap; if the account HAS a key, the worker refuses the
 * change with 422 `keys_rewrap_required`: the caller treats that as "must unlock before changing the password").
 * Deliberately does not touch `mk_wrapped_rc`: the recovery code does not change with the password, so its envelope
 * need not be touched here.
 */
export async function rewrapForPasswordChange(newPassword: string): Promise<{ mk_wrapped_pw: string } | null> {
  if (!masterKeyBytes) return null;
  const envelope = await wrapMasterKey(masterKeyBytes, { password: newPassword });
  return { mk_wrapped_pw: JSON.stringify(envelope) };
}

/**
 * Key of a SCOPE ('notes' in phase 1; future 'source:<id>'): fetches from GET /keys, unwraps with the MK and caches
 * in memory (lock() clears the cache too). Throws EutCryptoError if the session is locked or the scope does not
 * exist: the caller decides what to do (it is not this module's role to silence "I cannot encrypt this now").
 */
export async function getScopeKey(scope: string): Promise<CryptoKey> {
  const cached = scopeCache.get(scope);
  if (cached) return cached;
  if (!masterKey) throw new EutCryptoError("bad-key", "sessão de chave trancada");
  const { scopes } = await api.get<KeysResponse>("/keys");
  const wrapped = scopes[scope];
  if (!wrapped) throw new EutCryptoError("bad-payload", `sem chave de escopo '${scope}'`);
  const bytes = await unwrapScopeKey(wrapped, masterKey);
  const key = await importAesKey(bytes, false);
  scopeCache.set(scope, key);
  return key;
}
