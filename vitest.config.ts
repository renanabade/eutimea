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
      // "cloudflare:workers" really exists only inside workerd; vitest runs in plain Node. worker/index.ts
      // re-exports CryptoBackfillWorkflow (docs/ENCRYPTION.md, item D), which imports WorkflowEntrypoint from
      // it; without this alias, EVERY test importing the Worker would fail to resolve the module (see
      // tests/stubs/cloudflareWorkers.ts for what the stub covers).
      "cloudflare:workers": fileURLToPath(new URL("./tests/stubs/cloudflareWorkers.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
    // 20s instead of the default 5s. With content encryption (docs/ENCRYPTION.md), the CLONE paths do real
    // extra work: cloning a routine or adopting the demo account decrypts each row at the origin and
    // re-encrypts it at the destination, one by one; deleting an account scans every table. With the whole
    // suite in parallel, those tests grazed 5s and failed by TIMEOUT, never by assertion.
    testTimeout: 20_000,
    // hookTimeout has to follow: makeHarness() (tests/helpers/worker.ts) boots a Miniflare/workerd per call,
    // and several tests call it in beforeAll. Under high concurrency on Windows, the boot grazes the default
    // 10s, leaving `h` undefined → "Cannot read properties of undefined (reading 'dispose')".
    hookTimeout: 30_000,
    // Limits how many files run in parallel (default = number of CPUs). On Windows, each file may start its
    // own Miniflare/workerd; above four processes the D1 transport closed ("other side closed") and produced
    // dozens of false 500s/timeouts. `maxWorkers` limits concurrency in Vitest 4, which dropped minWorkers.
    ...testWorkers,
  },
});
