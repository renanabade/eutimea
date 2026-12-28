// shared/calendarLink.ts — o link de calendário que a pessoa cola, antes de virar rede.
//
// Serve à importação única e à assinatura (#75): Google (endereço secreto ou público em iCal),
// Outlook publicado, iCloud público, feeds de feriados e qualquer servidor ICS.
//
// POR QUE ELE É ESTRITO: quem digita o endereço é o usuário, e quem sai buscando é o nosso
// servidor. Um endereço livre transformaria o Worker em mensageiro para a rede interna de
// alguém (SSRF). O crivo daqui é o do TEXTO: esquema, credencial, porta, nomes internos e IP
// literal. O Worker completa resolvendo o nome por DNS antes do fetch (worker/lib/calendarFetch.ts),
// porque um nome público pode apontar para um endereço privado.

/** O mesmo teto do agendaIcsFetchSchema. Vive aqui para o crivo poder dizer "endereço longo
 *  demais" com o nome certo — passar direto faria o zValidator recusar com um 422 sem código, e
 *  o cliente traduziria uma falha PERMANENTE como "problema passageiro, tente de novo". */
export const CALENDAR_LINK_MAX_LENGTH = 2048;

export type CalendarLinkError = "empty" | "malformed" | "too_long" | "unsupported_scheme" | "unsupported_host";

export type CalendarLinkResult = { ok: true; url: string } | { ok: false; error: CalendarLinkError };

/** Nomes que nunca são um servidor de calendário público, ou que fariam o Worker buscar a si
 *  mesmo. O host do app (APP_URL) é conferido no Worker, que conhece o ambiente. */
const BLOCKED_SUFFIXES = ["localhost", "local", "internal", "lan", "home.arpa", "workers.dev", "eutimea.com"] as const;

/** Endereço IP literal (v4 já normalizado pelo `URL`, inclusive decimal e hex; v6 entre colchetes). */
export function isIpLiteral(hostname: string): boolean {
  return hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

export function hostBlocked(hostname: string): boolean {
  const host = hostname.replace(/\.$/, "").toLowerCase();
  if (!host.includes(".") || isIpLiteral(host)) return true;
  return BLOCKED_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function ipv4Blocked(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** Um endereço que o DNS devolveu cai em faixa interna, reservada ou de metadados? */
export function addressBlocked(address: string): boolean {
  const ip = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ipv4Blocked(ip);
  if (!ip.includes(":")) return true;
  const mapped = /::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return ipv4Blocked(mapped[1]!);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(ip)) return true;
  return (
    ip === "::" ||
    ip === "::1" ||
    /^f[cd]/.test(ip) ||
    /^fe[89ab]/.test(ip) ||
    /^ff/.test(ip) ||
    ip.startsWith("64:ff9b:") ||
    ip.startsWith("100:") ||
    ip.startsWith("2001:db8:") ||
    ip.startsWith("2002:")
  );
}

/**
 * Normaliza o que foi colado para uma URL https buscável, ou diz por que não dá.
 *
 * `webcal://` é o esquema que a Apple entrega no botão de compartilhar: mesmo endereço,
 * outro nome. Trocar por `https://` é o que todo leitor de calendário faz.
 */
export function normalizeCalendarLink(input: string): CalendarLinkResult {
  const raw = input.trim().replace(/^[<"']+|[>"']+$/g, "");
  if (!raw) return { ok: false, error: "empty" };
  if (raw.length > CALENDAR_LINK_MAX_LENGTH) return { ok: false, error: "too_long" };

  // A troca é no TEXTO, antes de parsear: `webcal:` é um esquema "não especial" e o padrão
  // do `URL` proíbe promovê-lo a `https:` pelo setter — a atribuição some sem erro.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase();
  let asHttps: string;
  if (scheme) {
    if (!["webcal", "webcals", "http", "https"].includes(scheme)) {
      return { ok: false, error: "unsupported_scheme" };
    }
    asHttps = raw.replace(/^[a-z][a-z0-9+.-]*:/i, "https:");
  } else if (/^[^\s/]+\.[^\s/]+(\/|$)/.test(raw)) {
    // Colado sem o começo ("p52-calendars.icloud.com/published/…"): ainda é um endereço.
    asHttps = `https://${raw}`;
  } else {
    return { ok: false, error: "malformed" };
  }

  let url: URL;
  try {
    url = new URL(asHttps);
  } catch {
    return { ok: false, error: "malformed" };
  }

  // Credencial embutida vazaria pra fora no nosso nome; porta fora do padrão vira varredura.
  if (url.username || url.password || (url.port && url.port !== "443" && url.port !== "80")) {
    return { ok: false, error: "unsupported_host" };
  }
  // Porta 80 era do http original; o pedido sempre sai em https, na porta padrão.
  url.port = "";
  if (hostBlocked(url.hostname)) return { ok: false, error: "unsupported_host" };

  url.hash = "";
  return { ok: true, url: url.toString() };
}

/**
 * O mesmo crivo para o `Location` de um redirecionamento. Servidores de calendário mandam de um
 * host para outro, então seguir é normal — seguir CEGAMENTE é que não: o redirect é
 * escolhido pelo outro lado e devolveria a porta que o crivo acabou de fechar.
 */
export function normalizeCalendarRedirect(location: string, from: string): CalendarLinkResult {
  let absolute: string;
  try {
    absolute = new URL(location, from).toString();
  } catch {
    return { ok: false, error: "malformed" };
  }
  return normalizeCalendarLink(absolute);
}

/** Um ICS de verdade começa por aqui. Serve de crivo do CORPO, que é o que de fato importa. */
export function looksLikeIcs(body: string): boolean {
  return /BEGIN:VCALENDAR/i.test(body.slice(0, 4096));
}
