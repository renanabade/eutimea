// Respostas de DNS-over-HTTPS para os testes que buscam link de calendário: nenhum teste sai para
// a rede. Nomes com "privado" resolvem para um endereço interno; o resto, para um público.
export const DOH_PREFIX = "https://cloudflare-dns.com/dns-query";

export function dohResponse(url: string): Response {
  const query = new URL(url).searchParams;
  const name = query.get("name") ?? "";
  const type = query.get("type");
  const answer =
    type === "AAAA" ? [] : [{ name, type: 1, TTL: 60, data: name.includes("privado") ? "10.0.0.5" : "17.253.144.10" }];
  return Response.json({ Status: 0, Answer: answer });
}
