// tests/icsFetch.test.ts: POST /agenda/ics/fetch, bringing in an iCloud public link.
//
// It is the ONLY route in the product where the server goes out to fetch an address chosen by the user. What is
// proven here is not just "it works": it is that the fence holds. An outside host does not even become a request, a
// redirect does not reopen the closed door, and a body that is not a calendar does not become an import.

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

/**
 * Intercepts iCloud and DNS; the rest goes to the real network (Miniflare uses fetch). The spy records only the
 * trips to the calendar, not the DNS queries.
 */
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

/**
 * The per-minute cap is per IP and the counter lives in the isolate. Without its own IP, one test would spend the
 * next one's quota. Each case speaks from a different address, as different users would.
 */
let ipCounter = 0;
const fromOwnIp = () => ({ "CF-Connecting-IP": `203.0.113.${++ipCounter}` });

describe("bring in a calendar by public link", () => {
  it("reads the iCloud link and returns the same preview as the file, without saving anything", async () => {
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
      // webcal:// becomes https:// before going out: it is the same address, with the scheme the network speaks.
      expect(spy.mock.calls[0]![0]).toBe("https://p52-calendars.icloud.com/published/2/ABC123");
      expect(result.json.name).toBe("Casa");
      expect(result.json.events).toHaveLength(1);
      expect(result.json.events[0].title).toBe("Dentista");
      expect(result.json.events[0].state).toBe("ready");
      // the `content` comes back along because import rereads the same text, without a second network trip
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

  it("what the preview showed is what the import saves", async () => {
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

  it("an internal host does not even become a request", async () => {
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

  // `content-length` is declared by WHOEVER ANSWERS, so it cannot serve as a cap on its own: without the header (or
  // with a lying one), the old read brought the WHOLE body into memory and only then compared it to the limit. Here
  // the body arrives in pieces, with no header at all, and the read has to give up along the way, not after
  // swallowing everything.
  it("a body that is too large stops midway, even without content-length", async () => {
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
              // 4 MB in total, double the cap. If the read does not give up, it reads everything.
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
      // gave up along the way: it never got to pull the whole 4 MB
      expect(entregue).toBeLessThan(4_000_000);
    } finally {
      await h.dispose();
    }
  });

  it("a redirect does not reopen the door the filter closed", async () => {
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

  it("follows the redirect when it stays inside iCloud", async () => {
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

  it("a closed calendar becomes a 'not public' message, not a network error", async () => {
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

  // iCloud answers 400 (not 404) for a published id that does not exist: a broken link, truncated in copy/paste or
  // already turned off. It is the most common failure and it is PERMANENT: it cannot fall into the "try again in a
  // moment" message, which puts the person in a loop with no way out.
  it.each([400, 404, 410])(
    "a link that no longer exists (%i) says to check the address, not to retry",
    async (status) => {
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
    },
  );

  it("a passing problem on the other side (5xx) is still 'try again'", async () => {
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

  it("an HTML page in place of the calendar does not become an import", async () => {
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

  it("stops fetching after many consecutive attempts from the same place", async () => {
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
      // what the limit holds back is the TRIP TO THE NETWORK, not just the response
      expect(spy).toHaveBeenCalledTimes(6);
    } finally {
      await h.dispose();
    }
  });

  it("fetches nothing for a calendar that is not the person's (§9)", async () => {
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
