#!/usr/bin/env node
// scripts/test-d1.mjs: runs the suite against REAL D1 (Miniflare/workerd).
//
// The harness normally uses in-process SQLite, because each query through Miniflare costs ~56ms of
// inter-process transport. `tests/d1Conformance.test.ts` proves the two behave the same, but it
// proves it by comparing a set of cases, not the whole app. So changes to persistence,
// access or sync also run here, on the affected file; the whole suite runs here every
// week in CI (job `d1` in .github/workflows/ci.yml).
//
// It exists as a Node script, and not as `EUT_TEST_D1=miniflare vitest run` in package.json, because
// environment variable prefixes do not work in Windows `cmd.exe`, and development alternates between
// Windows and Linux. `process.env` in a launcher works on all three systems.
//
//   npm run test:d1 # whole suite on real D1
//   npm run test:d1 -- tests/finance.test.ts # one file
//   npm run test:d1 -- -t "concurrency" # by name
//
// Concurrency is limited on purpose: each file starts its own workerd, and above a few simultaneous
// processes this machine closed the D1 transport ("other side closed"), producing
// dozens of false 500s. Better to be slow than to produce failures that are not defects.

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
