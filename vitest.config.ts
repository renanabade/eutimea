import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";
import { availableParallelism } from "node:os";

export function resolveTestWorkers(platform: NodeJS.Platform, parallelism: number) {
  const available = Math.max(1, parallelism);
  const workers = platform === "win32" ? Math.min(4, available) : Math.max(1, Math.floor(available / 2));
  return { maxWorkers: workers };
}

const testWorkers = resolveTestWorkers(process.platform, availableParallelism());

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
      // "cloudflare:workers" só existe de verdade dentro do workerd — o vitest roda em Node puro.
      // worker/index.ts reexporta CryptoBackfillWorkflow (docs/ENCRYPTION.md, item D), que importa
      // WorkflowEntrypoint de lá; sem este alias, TODO teste que importa o Worker quebraria ao
      // resolver o módulo (ver tests/stubs/cloudflareWorkers.ts pro porquê e o que o stub cobre).
      "cloudflare:workers": fileURLToPath(new URL("./tests/stubs/cloudflareWorkers.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
    // 20s em vez dos 5s padrão. Não é "esconder teste lento": depois da cifra de conteúdo
    // (docs/ENCRYPTION.md) os caminhos de CLONE fazem trabalho real a mais — clonar uma rotina ou
    // adotar o Scott decifra cada linha na origem (DEK do dono de lá) e recifra no destino (DEK de
    // quem recebe, id novo), uma a uma; apagar conta varre todas as tabelas. Rodando a suíte
    // inteira em paralelo, esses três raspavam os 5s (5245/5065/5021ms) e falhavam por TIMEOUT,
    // nunca por asserção — isolados sempre passaram. O teto novo dá folga pra carga sem deixar um
    // teste de verdade travado pendurar a suíte.
    testTimeout: 20_000,
    // hookTimeout precisa acompanhar: makeHarness() (tests/helpers/worker.ts) boota um
    // Miniflare/workerd por chamada, e vários testes o chamam dentro do beforeAll. Sob
    // concorrência alta no Windows, dezenas de processos workerd sobem juntos e o boot
    // raspa os 10s padrão — h indefinido → "Cannot read properties of undefined (reading
    // 'dispose')". 30s dá folga sem esconder um workerd de verdade travado.
    hookTimeout: 30_000,
    // Limita quantos arquivos rodam em paralelo (default = nº de CPUs). No Windows, cada arquivo
    // pode subir seu próprio Miniflare/workerd; acima de quatro processos esta máquina fechava o
    // transporte do D1 ("other side closed") e gerava dezenas de falsos 500/timeouts. `maxWorkers`
    // limita a concorrência no Vitest 4, que não aceita mais minWorkers.
    ...testWorkers,
  },
});
