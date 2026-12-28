// DNS-over-HTTPS responses for the tests that fetch calendar links: no test goes out to the network. Names
// containing "privado" resolve to an internal address; the rest, to a public one.
export const DOH_PREFIX = "https://cloudflare-dns.com/dns-query";

export function dohResponse(url: string): Response {
  const query = new URL(url).searchParams;
  const name = query.get("name") ?? "";
  const type = query.get("type");
  const answer =
    type === "AAAA" ? [] : [{ name, type: 1, TTL: 60, data: name.includes("privado") ? "10.0.0.5" : "17.253.144.10" }];
  return Response.json({ Status: 0, Answer: answer });
}
