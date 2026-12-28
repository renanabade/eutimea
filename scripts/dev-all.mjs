// scripts/dev-all.mjs: starts the WORKER (wrangler dev :8787) and the FRONTEND (vite) TOGETHER.
//
// In dev, Vite proxies /api/* → http://localhost:8787 (see vite.config.ts). Running only
// `npm run dev` leaves the proxy without a target: every /api fails with "internal server error" /
// "connection closed", and nothing checks or saves. This script avoids that (one command, two processes),
// forwarding the output of both and taking both down together on Ctrl-C.

import { spawn } from "node:child_process";
import { watch } from "node:fs";

// On Windows npm is a .cmd: `spawn("npm", …, { shell: false })` dies with ENOENT (and since
// Node 20.12 it does not run even with the exact name, because .cmd requires a shell). Only there we use a shell;
// on Linux/macOS it stays without one.
const isWin = process.platform === "win32";
const run = (name, args) =>
  spawn(isWin ? "npm.cmd" : "npm", ["run", name, ...args], {
    // The coordinator process is the only one that reads the terminal. This keeps Wrangler's interactive
    // mode from capturing Ctrl-C before we can shut down or restart the whole tree.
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
    // `npm run` creates children (wrangler/workerd or vite). The negative group reaches all of them.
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

// The Vite build empties and replaces `dist`. An already open Wrangler keeps the old manifest
// and starts answering 404 on the SPA until restarted. We restart only the Worker, with a debounce;
// Vite stays alive and the canonical address :8787 comes back with the freshly created build.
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
  // With a shell, the child is cmd.exe: killing it would leave wrangler/vite orphaned holding :8787.
  // On Unix each command runs in its own group, so we also reach workerd and vite.
  for (const p of [worker, front]) {
    stopProcessTree(p, signal);
  }
};

process.on("SIGINT", () => stopAll("SIGINT"));
process.on("SIGTERM", () => stopAll("SIGTERM"));

front.on("exit", (code) => {
  // if the frontend dies, take down the Worker and propagate the exit code (never leave half an app running).
  stopAll();
  process.exitCode = code ?? 0;
});
