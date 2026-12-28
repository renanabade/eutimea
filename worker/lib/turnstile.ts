// worker/lib/turnstile.ts — verificação server-side do Cloudflare Turnstile (siteverify).
//
// O widget da UI só gera o token; quem decide é ESTA chamada — validar só no cliente é
// teatro. Fail-closed de propósito: siteverify fora do ar/erro de rede = token inválido
// (registro é raro; deixar bot passar durante uma queda seria o pior dos dois erros).

interface SiteverifyResponse {
  success: boolean;
  "error-codes"?: string[];
  action?: string;
  hostname?: string;
}

/** A secret PÚBLICA de teste do Cloudflare ("sempre passa"), usada só no staging. O siteverify dela
 *  devolve hostname e action fictícios, então a conferência dos dois não se aplica. */
const TEST_SECRET = "1x0000000000000000000000000000000AA";

export async function verifyTurnstile(
  token: string,
  secret: string,
  ip: string | undefined,
  expected?: { action?: string; hostname?: string },
): Promise<boolean> {
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set("remoteip", ip); // amarra a validação ao IP que resolveu o desafio

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
    });
    if (!res.ok) return false;

    const data = (await res.json()) as SiteverifyResponse;
    const test = secret === TEST_SECRET;
    const actionOk = test || !expected?.action || data.action === expected.action;
    const hostnameOk = test || !expected?.hostname || data.hostname === expected.hostname;
    if (!data.success || !actionOk || !hostnameOk) {
      console.warn("turnstile_failed", data["error-codes"], { actionOk, hostnameOk });
    }
    return data.success === true && actionOk && hostnameOk;
  } catch (err) {
    console.error("turnstile_error", err);
    return false;
  }
}
