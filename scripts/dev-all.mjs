// scripts/dev-all.mjs — sobe o WORKER (wrangler dev :8787) e o FRONT (vite) JUNTOS.
//
// Em dev, o Vite faz proxy de /api/* → http://localhost:8787 (ver vite.config.ts). Rodar só
// `npm run dev` deixa o proxy sem alvo → todo /api falha com "internal server error" /
// "connection closed", e nada marca/salva. Este script evita isso (um comando, dois processos),
// encaminhando a saída dos dois e derrubando ambos junto ao Ctrl-C.

import { spawn } from "node:child_process";
import { watch } from "node:fs";

// No Windows o npm é um .cmd: `spawn("npm", …, { shell: false })` morre com ENOENT (e desde o
// Node 20.12 nem com o nome exato roda — .cmd exige shell). Só ali usamos shell; no Linux/macOS
// segue sem shell, como era.
const isWin = process.platform === "win32";
const run = (name, args) =>
  spawn(isWin ? "npm.cmd" : "npm", ["run", name, ...args], {
    // O processo coordenador é o único que lê o terminal. Isso evita que o modo interativo do
    // Wrangler capture Ctrl-C antes de conseguirmos encerrar/reiniciar a árvore inteira.
    stdio: ["ignore", "inherit", "inherit"],
    shell: isWin,
    detached: !isWin,
  });

const stopProcessTree = (proc, signal = "SIGINT") => {
  if (!proc.pid) return;
  if (isWin) {
    spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore" });
    return;
  }
  try {
    // `npm run` cria filhos (wrangler/workerd ou vite). O grupo negativo alcança todos eles.
    process.kill(-proc.pid, signal);
  } catch {
    proc.kill(signal);
  }
};

let closing = false;
let restartingWorker = false;
let restartTimer = null;
let worker = run("worker:dev", []);
const front = run("dev", []);

const attachWorker = (proc) => {
  proc.on("exit", (code) => {
    if (closing) return;
    if (restartingWorker) {
      restartingWorker = false;
      worker = run("worker:dev", []);
      attachWorker(worker);
      return;
    }
    stopAll();
    process.exitCode = code ?? 0;
  });
};
attachWorker(worker);

// O Vite build esvazia/substitui `dist`. O Wrangler que já estava aberto conserva o manifesto
// antigo e passa a responder 404 na SPA até reiniciar. Reiniciamos só o Worker, com debounce;
// o Vite continua vivo e o endereço canônico :8787 volta com o build recém-criado.
const distWatcher = watch("dist", { persistent: false }, () => {
  if (closing) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    if (closing || restartingWorker) return;
    restartingWorker = true;
    process.stdout.write("dist mudou; reiniciando o Worker em :8787…\n");
    stopProcessTree(worker, "SIGINT");
  }, 600);
});

const stopAll = (signal = "SIGINT") => {
  if (closing) return;
  closing = true;
  distWatcher.close();
  if (restartTimer) clearTimeout(restartTimer);
  // Com shell, o filho é o cmd.exe — matá-lo deixaria wrangler/vite órfãos segurando a :8787.
  // No Unix cada comando roda em um grupo próprio; assim também alcançamos workerd e vite.
  for (const p of [worker, front]) {
    stopProcessTree(p, signal);
  }
};

process.on("SIGINT", () => stopAll("SIGINT"));
process.on("SIGTERM", () => stopAll("SIGTERM"));

front.on("exit", (code) => {
  // se o front cai, derruba o Worker e propaga o código (não deixa meio-app de pé).
  stopAll();
  process.exitCode = code ?? 0;
});
