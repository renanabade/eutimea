// tests/stubs/cloudflareWorkers.ts: minimal stub of the virtual module "cloudflare:workers" (it only really exists
// inside workerd/Cloudflare; wrangler resolves it natively when bundling for the real deploy). Vitest runs in plain
// Node, and worker/index.ts re-exports CryptoBackfillWorkflow (docs/ENCRYPTION.md, item D). Without this stub,
// EVERY test that imports the Worker (practically the whole suite, via tests/helpers/worker.ts) would break with
// "Cannot find module 'cloudflare:workers'" when trying to resolve `import { WorkflowEntrypoint } from
// "cloudflare:workers"`.
//
// Aliased in vitest.config.ts. The Workflow ITSELF is never exercised by this stub: the logic that matters is
// tested directly via worker/lib/backfill.ts (tests/backfillUser.test.ts), which depends on nothing here. This only
// needs to be enough for `class X extends WorkflowEntrypoint {}` not to blow up when IMPORTING the module.
export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
  protected ctx: unknown;
  protected env: Env;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
  // never called in tests (the real Workflow only runs inside Cloudflare); present only to match the shape of the
  // real abstract class.
  run(_event: unknown, _step: unknown): Promise<unknown> {
    return Promise.resolve(undefined);
  }
}

// types used only as `import type` in worker/workflows/cryptoBackfill.ts: they need no runtime value, but some
// bundlers complain if the specifier exports nothing with that name when mistakenly imported as a value; we keep
// them as `unknown` to be safe.
export type WorkflowEvent<T = unknown> = { payload: T; timestamp: Date; instanceId: string };
export type WorkflowStep = {
  do: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
};
