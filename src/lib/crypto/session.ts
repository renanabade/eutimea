// src/lib/crypto/session.ts — a SESSÃO DE CHAVE: destrava a MK uma vez (login, ou um dia um
// reload via device.ts) e vive em memória enquanto a aba estiver aberta. Nenhum componente ainda
// chama isto de verdade nesta PR (nenhuma UI nova) — é o encanamento que as PRs seguintes (2+,
// cifrar o Caderno) vão consumir via getScopeKey().
//
// A MK NUNCA sai deste módulo em claro: os consumidores recebem só a CryptoKey (não-extraível)
// ou, no caso de getScopeKey, a chave de escopo já pronta pra usar. Os bytes crus da MK ficam
// num closure privado só pra uma operação que PRECISA deles (re-embrulhar no troca-de-senha —
// wrapMasterKey trabalha com bytes, não com CryptoKey) — não é uma exceção à regra "nunca sai",
// é a mesma memória de processo que a CryptoKey já vive; a proteção real (chave não-extraível +
// device.ts) é sobre o que SOBREVIVE a um reload/exfiltração, não sobre "nenhum byte da MK existe
// na heap do JS", que não é alcançável em navegador nenhum.

import { api } from "@/lib/api";
import { EutCryptoError } from "./bytes";
import { importAesKey, unwrapMasterKey, unwrapScopeKey, wrapMasterKey, type KeyEnvelope } from "./envelope";
import { loadMasterKey, saveMasterKey } from "./device";

interface KeysResponse {
  keys: { mk_wrapped_pw: string | null; mk_wrapped_rc: string | null; enc_state: string; key_version: number };
  scopes: Record<string, string>;
}

let masterKey: CryptoKey | null = null;
let masterKeyBytes: Uint8Array | null = null; // só pro re-embrulho da troca de senha; some no lock()
const scopeCache = new Map<string, CryptoKey>();

export function isUnlocked(): boolean {
  return masterKey !== null;
}

/** A MK como CryptoKey não-extraível — é o que qualquer operação de cifra de conteúdo usa
 *  (encryptField/decryptField continuam recebendo a chave de ESCOPO, não esta; a MK só embrulha
 *  chaves de escopo). `null` = sessão trancada (conta sem cifra, ou ainda não destrancou). */
export function getMasterKey(): CryptoKey | null {
  return masterKey;
}

/** Esquece a MK e tudo que veio dela. Não mexe no que está salvo em device.ts — quem quiser
 *  apagar o dispositivo também chama clearDevice() (fora do escopo desta PR: sem wiring de
 *  logout ainda). */
export function lock(): void {
  masterKey = null;
  masterKeyBytes = null;
  scopeCache.clear();
}

async function adoptMasterKey(bytes: Uint8Array, persist: boolean): Promise<void> {
  masterKeyBytes = bytes;
  masterKey = await importAesKey(bytes, false);
  scopeCache.clear();
  if (persist) await saveMasterKey(bytes); // best-effort — device.ts nunca lança
}

/** Destranca a MK com a SENHA (o caminho do login). `false` cobre "conta sem cifra" (enc_state
 *  'off') e "senha errada/envelope corrompido" igualmente — quem chama nunca deveria tratar isso
 *  como erro fatal: falhar aqui NUNCA pode bloquear o login (a conta abre; só o conteúdo cifrado
 *  fica travado até destravar de novo). */
export async function unlockWithPassword(password: string): Promise<boolean> {
  try {
    const { keys } = await api.get<KeysResponse>("/keys");
    if (keys.enc_state === "off" || !keys.mk_wrapped_pw) return false;
    const envelope = JSON.parse(keys.mk_wrapped_pw) as KeyEnvelope;
    const bytes = await unwrapMasterKey(envelope, { password });
    await adoptMasterKey(bytes, true);
    return true;
  } catch (e) {
    if (e instanceof EutCryptoError) return false; // senha errada / envelope ruim: não é bug
    return false; // rede/servidor indisponível: idem — o login já aconteceu, não é hora de lançar
  }
}

/** Reidrata a MK a partir do que ficou salvo no dispositivo (device.ts), sem pedir senha —
 *  o caminho de "sobrevive a um reload". Ainda NÃO é chamado no boot do app nesta PR (isso é
 *  wiring de produto — a "tela de destrave" da falha #5 do CHECKLIST_CIFRA — que fica pra uma PR
 *  futura); o módulo já suporta pra quando isso for ligado. */
export async function tryResumeFromDevice(): Promise<boolean> {
  const bytes = await loadMasterKey();
  if (!bytes) return false;
  await adoptMasterKey(bytes, false); // já veio do device — não precisa regravar
  return true;
}

/** Re-embrulha a MK com a senha NOVA — o que a troca de senha em Ajustes manda junto no mesmo
 *  request (`mk_wrapped_pw`). `null` = sessão trancada (nada a re-embrulhar; se a conta TEM
 *  chave, o worker recusa a troca com 422 `keys_rewrap_required` — quem chama trata isso como
 *  "precisa destrancar antes de trocar a senha"). Não mexe em `mk_wrapped_rc` de propósito: o
 *  recovery code não muda com a senha, então seu envelope não precisa ser tocado aqui. */
export async function rewrapForPasswordChange(newPassword: string): Promise<{ mk_wrapped_pw: string } | null> {
  if (!masterKeyBytes) return null;
  const envelope = await wrapMasterKey(masterKeyBytes, { password: newPassword });
  return { mk_wrapped_pw: JSON.stringify(envelope) };
}

/** Chave de um ESCOPO ('notes' na fase 1; futuro 'source:<id>') — busca em GET /keys, desembrulha
 *  com a MK e cacheia em memória (lock() limpa o cache junto). Lança EutCryptoError se a sessão
 *  estiver trancada ou o escopo não existir — quem chama decide o que fazer (não é papel deste
 *  módulo silenciar "não consigo cifrar isto agora"). */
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
