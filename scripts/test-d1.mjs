#!/usr/bin/env node
// scripts/test-d1.mjs — roda a suíte contra o D1 de VERDADE (Miniflare/workerd).
//
// O harness normalmente usa SQLite em processo, porque cada query pelo Miniflare custa ~56ms de
// transporte entre processos. `tests/d1Conformance.test.ts` prova que os dois se comportam igual —
// mas prova comparando um conjunto de casos, não o app inteiro. Então mudança de persistência,
// acesso ou sincronização roda também aqui, no arquivo afetado; a suíte inteira roda aqui toda
// semana no CI (job `d1` de .github/workflows/ci.yml).
//
// Existe como script Node, e não como `EUT_TEST_D1=miniflare vitest run` no package.json, porque
// prefixo de variável de ambiente não funciona no `cmd.exe` do Windows — e o autor alterna entre
// Windows e Linux. `process.env` num lançador funciona nos três sistemas.
//
//   npm run test:d1                          # suíte inteira no D1 real
//   npm run test:d1 -- tests/finance.test.ts # um arquivo
//   npm run test:d1 -- -t "concorrência"     # por nome
//
// Concorrência é limitada de propósito: cada arquivo sobe seu próprio workerd, e acima de poucos
// processos simultâneos esta máquina fechava o transporte do D1 ("other side closed"), gerando
// dezenas de falsos 500. Melhor demorar do que produzir vermelho que não é defeito.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const temLimite = args.some((a) => a.startsWith("--maxWorkers"));

const filhos = spawn(
  process.execPath,
  [
    fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url)),
    "run",
    ...(temLimite ? [] : ["--maxWorkers=2"]),
    ...args,
  ],
  {
    stdio: "inherit",
    env: { ...process.env, EUT_TEST_D1: "miniflare" },
  },
);

filhos.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
