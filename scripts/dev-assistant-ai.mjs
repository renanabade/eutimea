import { readFile, writeFile, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
const service = process.env.EUTIMEA_BUDGET_SERVICE;
if (!service || !/^[a-z0-9-]+$/.test(service)) {
  console.error(
    "Set EUTIMEA_BUDGET_SERVICE to the deployed Worker exposing AssistantBudgetService. Its budget includes development and production.",
  );
  process.exit(1);
}
const path = ".wrangler.assistant-ai.toml";
let config = await readFile("wrangler.local.toml", "utf8");
config = config.replace(
  'APP_ENV = "development"',
  'APP_ENV = "development"\nASSISTANT_V2 = "1"\nASSISTANT_AI_REMOTE = "1"',
);
config +=
  '\n[ai]\nbinding = "AI"\nremote = true\n\n[[services]]\nbinding = "ASSISTANT_REMOTE_BUDGET"\nservice = "' +
  service +
  '"\nentrypoint = "AssistantBudgetService"\nremote = true\n';
await writeFile(path, config);
const child = spawn(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "dev", "--config", path, "--port", "8787"],
  { stdio: "inherit" },
);
child.on("exit", async (code) => {
  await unlink(path).catch(() => {});
  process.exitCode = code ?? 1;
});
