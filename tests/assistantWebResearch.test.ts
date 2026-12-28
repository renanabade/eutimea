import { afterEach, expect, it, vi } from "vitest";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.dispose();
  h = undefined;
});

it("serves research requested by the person and returns citable URLs", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        web: {
          results: [
            {
              title: "Spacing practice",
              url: "https://www.example.edu/research/spacing",
              description: "Revisões espaçadas podem ajudar a retenção.",
            },
          ],
        },
      }),
    ),
  );
  let toolResult: unknown;
  h = await makeHarness({
    BRAVE_SEARCH_API_KEY: "brave_test",
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const tool = (input.messages ?? []).findLast((entry) => entry.role === "tool");
        if (tool) {
          toolResult = JSON.parse(tool.content);
          return {
            choices: [
              { message: { content: "Achei este estudo: https://www.example.edu/research/spacing", tool_calls: [] } },
            ],
          };
        }
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "web-1",
                    function: {
                      name: "search_web",
                      arguments: JSON.stringify({ query: "spaced practice learning research" }),
                    },
                  },
                ],
              },
            },
          ],
        };
      },
    },
  });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "pesquise evidências sobre revisão espaçada e me mostre as fontes",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  expect(toolResult).toMatchObject({
    ok: true,
    data: {
      results: [
        {
          title: "Spacing practice",
          url: "https://www.example.edu/research/spacing",
          snippet: "Revisões espaçadas podem ajudar a retenção.",
        },
      ],
    },
  });
});

it("reads a public page to support the answer and refuses a private address", async () => {
  const fetchSpy = vi.fn(
    async () =>
      new Response(
        "<html><title>Estudo</title><main><h1>Estudo</h1><p>Intervalos ajudam a consolidar o aprendizado.</p></main></html>",
        { headers: { "content-type": "text/html" } },
      ),
  );
  vi.stubGlobal("fetch", fetchSpy);
  const results: unknown[] = [];
  let round = 0;
  h = await makeHarness({
    AI: {
      run: async (_model: string, input: { messages?: Array<{ role: string; content: string }> }) => {
        const tools = (input.messages ?? []).filter((entry) => entry.role === "tool");
        if (tools.length > results.length) results.push(JSON.parse(tools.at(-1)!.content));
        round++;
        if (round <= 2)
          return {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: `web-${round}`,
                      function: {
                        name: "read_web_page",
                        arguments: JSON.stringify({
                          url: round === 1 ? "https://www.example.edu/research/spacing" : "http://127.0.0.1/private",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          };
        return { choices: [{ message: { content: "Consultei a página pública.", tool_calls: [] } }] };
      },
    },
  });
  const user = await h.createUser();
  await h.db
    .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
    .bind(`ent-${user.id}`, user.id)
    .run();
  const response = await h.request(user.token, "POST", "/api/assistant/chat", {
    message: "leia a pesquisa sobre intervalos e me mostre o conteúdo",
    request_id: crypto.randomUUID(),
  });
  expect(response.status).toBe(200);
  expect(results[0]).toMatchObject({
    ok: true,
    data: { url: "https://www.example.edu/research/spacing", text: expect.stringContaining("Intervalos ajudam") },
  });
  expect(results[1]).toMatchObject({ ok: false, error: "invalid_web_url" });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});
