// tests/icsFetch.test.ts — POST /agenda/ics/fetch: trazer do link público do iCloud.
//
// É a ÚNICA rota do produto em que o servidor sai buscando um endereço escolhido pelo usuário.
// O que se prova aqui não é só "funciona": é que o cerco segura — host de fora nem chega a virar
// requisição, redirecionamento não reabre a porta fechada, e corpo que não é calendário não vira
// importação.

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness } from "./helpers/worker";
import { DOH_PREFIX, dohResponse } from "./helpers/dns";

afterEach(() => vi.unstubAllGlobals());

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Apple Inc.//iOS//EN",
  "X-WR-CALNAME:Casa",
  "BEGIN:VEVENT",
  "UID:evento-do-iphone@icloud.com",
  "DTSTAMP:20260810T120000Z",
  "SUMMARY:Dentista",
  "DTSTART:20260812T140000",
  "DTEND:20260812T150000",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const LINK = "webcal://p52-calendars.icloud.com/published/2/ABC123";

/** Intercepta o iCloud e o DNS; o resto segue para a rede real (o Miniflare usa fetch). O espião
 *  registra só as idas ao calendário, não as consultas de DNS. */
function stubIcloud(handler: (url: string) => Response) {
  const real = globalThis.fetch;
  const spy = vi.fn(async (url: string) => handler(url));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(DOH_PREFIX)) return dohResponse(url);
      if (url.includes("icloud.com") || url.includes("privado")) return spy(url);
      return real(input as RequestInfo, init);
    }),
  );
  return spy;
}

async function calendarSource(h: Awaited<ReturnType<typeof makeHarness>>, token: string) {
  const source = await h.request(token, "POST", "/api/sources", { type: "calendar", title: "Agenda" });
  return source.json.source.id as string;
}

/** O teto por minuto é por IP e o contador vive no isolate — sem um IP próprio, um teste gastaria
 *  a cota do seguinte. Cada caso fala de um endereço diferente, como usuários diferentes falariam. */
let ipCounter = 0;
const fromOwnIp = () => ({ "CF-Connecting-IP": `203.0.113.${++ipCounter}` });

describe("trazer calendário pelo link público", () => {
  it("lê o link do iCloud e devolve o mesmo preview do arquivo, sem gravar nada", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      const spy = stubIcloud(() => new Response(ICS, { headers: { "content-type": "text/calendar" } }));

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(200);
      // webcal:// vira https:// antes de sair — é o mesmo endereço, com o esquema que a rede fala.
      expect(spy.mock.calls[0]![0]).toBe("https://p52-calendars.icloud.com/published/2/ABC123");
      expect(result.json.name).toBe("Casa");
      expect(result.json.events).toHaveLength(1);
      expect(result.json.events[0].title).toBe("Dentista");
      expect(result.json.events[0].state).toBe("ready");
      // o `content` volta junto porque o import relê o mesmo texto — sem segunda ida à rede
      expect(result.json.content).toContain("BEGIN:VCALENDAR");

      const saved = await h.db
        .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1")
        .bind(user.id)
        .first<{ n: number }>();
      expect(saved!.n).toBe(0);
    } finally {
      await h.dispose();
    }
  });

  it("o que o preview mostrou é o que o import grava", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      stubIcloud(() => new Response(ICS, { headers: { "content-type": "text/calendar" } }));

      const fetched = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );
      const imported = await h.request(user.token, "POST", "/api/agenda/ics/import", {
        source_id: sourceId,
        content: fetched.json.content,
        selected_ids: fetched.json.events.map((event: { id: string }) => event.id),
        conflict_strategy: "skip",
      });

      expect(imported.status).toBe(200);
      expect(imported.json.imported).toBe(1);
      const row = await h.db
        .prepare("SELECT title FROM agenda_events WHERE user_id = ?1")
        .bind(user.id)
        .first<{ title: string }>();
      expect(row!.title).toBe("Dentista");
    } finally {
      await h.dispose();
    }
  });

  it("host interno nem vira requisição", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      const spy = stubIcloud(() => new Response(ICS));

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        {
          source_id: sourceId,
          url: "https://intranet.local/agenda.ics",
        },
        fromOwnIp(),
      );

      expect(result.status).toBe(400);
      expect(result.json.error).toBe("link_unsupported_host");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      await h.dispose();
    }
  });

  // O `content-length` é declarado por QUEM RESPONDE, então não serve de teto sozinho: sem o
  // cabeçalho (ou com um mentiroso), a leitura antiga trazia o corpo INTEIRO para a memória e só
  // então comparava com o limite. Aqui o corpo chega em pedaços, sem cabeçalho nenhum, e a leitura
  // tem que desistir no caminho — não depois de engolir tudo.
  it("corpo grande demais para no meio, mesmo sem content-length", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);

      let entregue = 0;
      stubIcloud(() => {
        const pedaco = new TextEncoder().encode("X".repeat(64 * 1024));
        return new Response(
          new ReadableStream({
            pull(controller) {
              // 4 MB no total — o dobro do teto. Se a leitura não desistir, ela lê tudo.
              if (entregue >= 4_000_000) {
                controller.close();
                return;
              }
              entregue += pedaco.byteLength;
              controller.enqueue(pedaco);
            },
          }),
          { headers: { "content-type": "text/calendar" } },
        );
      });

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(400);
      expect(result.json.error).toBe("link_too_large");
      // desistiu no caminho: nunca chegou a puxar os 4 MB inteiros
      expect(entregue).toBeLessThan(4_000_000);
    } finally {
      await h.dispose();
    }
  });

  it("redirecionamento não reabre a porta que o crivo fechou", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      stubIcloud(
        () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }),
      );

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(400);
      expect(result.json.error).toBe("link_unsupported_host");
    } finally {
      await h.dispose();
    }
  });

  it("segue o redirecionamento quando ele continua dentro do iCloud", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      const spy = stubIcloud((url) =>
        url.includes("p52")
          ? new Response(null, {
              status: 302,
              headers: { location: "https://p99-calendars.icloud.com/published/2/ABC123" },
            })
          : new Response(ICS, { headers: { "content-type": "text/calendar" } }),
      );

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(200);
      expect(result.json.events).toHaveLength(1);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      await h.dispose();
    }
  });

  it("calendário fechado vira recado de 'não está público', não erro de rede", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      stubIcloud(() => new Response("no", { status: 403 }));

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(400);
      expect(result.json.error).toBe("link_private");
    } finally {
      await h.dispose();
    }
  });

  // O iCloud responde 400 (não 404) para um id publicado que não existe — link torto, truncado
  // no copiar/colar ou já desligado. É a falha mais comum e é PERMANENTE: não pode cair no
  // recado de "tente de novo em instantes", que põe a pessoa num laço sem saída.
  it.each([400, 404, 410])("link que não existe mais (%i) manda conferir o endereço, não repetir", async (status) => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      stubIcloud(() => new Response("nope", { status }));

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(400);
      expect(result.json.error).toBe("link_not_found");
    } finally {
      await h.dispose();
    }
  });

  it("problema passageiro do outro lado (5xx) continua sendo 'tente de novo'", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      stubIcloud(() => new Response("oops", { status: 503 }));

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(502);
      expect(result.json.error).toBe("link_unreachable");
    } finally {
      await h.dispose();
    }
  });

  it("página HTML no lugar do calendário não vira importação", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      stubIcloud(
        () =>
          new Response("<!doctype html><html><body>iCloud</body></html>", {
            headers: { "content-type": "text/html" },
          }),
      );

      const result = await h.request(
        user.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(400);
      expect(result.json.error).toBe("link_not_calendar");
    } finally {
      await h.dispose();
    }
  });

  it("para de buscar depois de muitas tentativas seguidas do mesmo lugar", async () => {
    const h = await makeHarness();
    try {
      const user = await h.createUser("Ana");
      const sourceId = await calendarSource(h, user.token);
      const spy = stubIcloud(() => new Response(ICS, { headers: { "content-type": "text/calendar" } }));
      const sameIp = fromOwnIp();

      const codes: number[] = [];
      for (let attempt = 0; attempt < 8; attempt++) {
        codes.push(
          (await h.request(user.token, "POST", "/api/agenda/ics/fetch", { source_id: sourceId, url: LINK }, sameIp))
            .status,
        );
      }

      expect(codes.filter((code) => code === 200)).toHaveLength(6);
      expect(codes.slice(6)).toEqual([429, 429]);
      // o que o limite segura é a IDA À REDE, não só a resposta
      expect(spy).toHaveBeenCalledTimes(6);
    } finally {
      await h.dispose();
    }
  });

  it("não busca nada para agenda que não é da pessoa (§9)", async () => {
    const h = await makeHarness();
    try {
      const dona = await h.createUser("Ana");
      const outra = await h.createUser("Bruno");
      const sourceId = await calendarSource(h, dona.token);
      const spy = stubIcloud(() => new Response(ICS));

      const result = await h.request(
        outra.token,
        "POST",
        "/api/agenda/ics/fetch",
        { source_id: sourceId, url: LINK },
        fromOwnIp(),
      );

      expect(result.status).toBe(404);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      await h.dispose();
    }
  });
});
