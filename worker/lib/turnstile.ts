// worker/lib/turnstile.ts: server-side verification of Cloudflare Turnstile (siteverify).
//
// The UI widget only generates the token; THIS call decides. Validating only on the client is theater. Fail-closed
// on purpose: siteverify down or a network error = invalid token (sign-up is rare; letting a bot through during an
// outage would be the worse of the two errors).

interface SiteverifyResponse {
  success: boolean;
  "error-codes"?: string[];
  action?: string;
  hostname?: string;
}

/**
 * Cloudflare's PUBLIC test secret ("always passes"), used only on staging. Its siteverify returns fictitious
 * hostname and action, so checking both does not apply.
 */
const TEST_SECRET = "1x0000000000000000000000000000000AA";

export async function verifyTurnstile(
  token: string,
  secret: string,
  ip: string | undefined,
  expected?: { action?: string; hostname?: string },
): Promise<boolean> {
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set("remoteip", ip); // binds the validation to the IP that solved the challenge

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
