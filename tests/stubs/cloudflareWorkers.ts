// tests/stubs/cloudflareWorkers.ts — stub mínimo do módulo virtual "cloudflare:workers" (só existe
// de verdade dentro do workerd/Cloudflare; wrangler resolve nativamente na hora de empacotar pro
// deploy real). O vitest roda em Node puro, e worker/index.ts reexporta CryptoBackfillWorkflow
// (docs/ENCRYPTION.md, item D) — sem este stub, TODO teste que importa o Worker (praticamente a
// suíte inteira, via tests/helpers/worker.ts) quebraria com "Cannot find module
// 'cloudflare:workers'" ao tentar resolver `import { WorkflowEntrypoint } from "cloudflare:workers"`.
//
// Aliasado em vitest.config.ts. O Workflow em SI nunca é exercitado por este stub — a lógica que
// importa é testada direto via worker/lib/backfill.ts (tests/backfillUser.test.ts), que não
// depende de nada daqui. Isto só precisa bastar pra `class X extends WorkflowEntrypoint {}` não
// explodir na hora de IMPORTAR o módulo.
export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
  protected ctx: unknown;
  protected env: Env;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
  // nunca chamado nos testes (o Workflow real só roda dentro da Cloudflare) — presente só pra
  // bater a forma da classe abstrata de verdade.
  run(_event: unknown, _step: unknown): Promise<unknown> {
    return Promise.resolve(undefined);
  }
}

// tipos usados só como `import type` em worker/workflows/cryptoBackfill.ts — não precisam de valor
// em runtime, mas alguns bundlers reclamam se o specifier não exportar nada com aquele nome quando
// importado como valor por engano; mantemos como `unknown` por segurança.
export type WorkflowEvent<T = unknown> = { payload: T; timestamp: Date; instanceId: string };
export type WorkflowStep = {
  do: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
};
