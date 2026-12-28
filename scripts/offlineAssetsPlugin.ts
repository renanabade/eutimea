import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin, ResolvedConfig } from "vite";

// These are shell entry points, not a promise that every feature works offline.
// Keep API, OAuth callbacks, arbitrary paths and parameterized routes out.
const navigationPaths = ["/", "/rhythm", "/tasks", "/calendar", "/statistics", "/areas", "/now", "/settings"];
const publicShellFiles = [
  "favicon-v3.svg",
  "favicon-v3-32.png",
  "favicon-v3.ico",
  "favicon.ico",
  "apple-touch-icon-v3-180.png",
  "manifest.webmanifest",
  "icon-v3-192.png",
  "icon-v3-512.png",
  "icon-v3-512-maskable.png",
];
const digest = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("base64");

/** Precache build bytes only; never discover assets from runtime requests. */
export function offlineAssetsPlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "eutimea-offline-assets",
    apply: "build",
    enforce: "post",
    configResolved(resolved) {
      config = resolved;
    },
    generateBundle: {
      // Vite's import-analysis generateBundle rewrites dynamic imports/preload
      // dependencies after user post plugins. Hash only after that final rewrite.
      order: "post",
      async handler(_, bundle) {
        if (config.build.ssr) return;
        if (config.base !== "/") throw new Error("Offline assets require the app's root base (/).");
        const html = bundle["index.html"];
        if (!html || html.type !== "asset") throw new Error("Offline assets require a built index.html.");
        const runtime = await readFile(new URL("./offlineAssetsWorker.js", import.meta.url), "utf8");
        const shellBytes = html.source;
        const shellName = `assets/offline-shell-${createHash("sha256").update(shellBytes).digest("hex").slice(0, 20)}.html`;
        // Cloudflare's default html_handling redirects .html to its extensionless URL.
        // Fetch the canonical URL directly; redirects are deliberately rejected below.
        const shellUrl = shellName.replace(/\.html$/, "");
        const entries = new Map<string, string>();
        let deploymentHeaders = "";
        const add = (name: string, bytes: string | Uint8Array) => {
          // Root-relative static URLs only, even if another build plugin emits unexpected names.
          if (
            !/^[\w./-]+$/.test(name) ||
            name.split("/").some((part) => part === "..") ||
            name.startsWith("/") ||
            /^api(?:\/|$)/i.test(name)
          ) {
            throw new Error(`Unsafe offline asset path: ${name}`);
          }
          entries.set(`/${name}`, digest(bytes));
        };
        add(shellUrl, shellBytes);
        for (const output of Object.values(bundle)) {
          if (output.type === "chunk") add(output.fileName, output.code);
          else if (/\.(?:json|css|woff2?|ttf|otf|png|svg|jpe?g|webp|avif|ico|gif)$/.test(output.fileName)) {
            add(output.fileName, output.source);
          }
        }
        if (config.publicDir) {
          const publicNames = await readdir(config.publicDir);
          if (publicNames.includes("_headers"))
            deploymentHeaders = await readFile(join(config.publicDir, "_headers"), "utf8");
          for (const name of publicShellFiles.filter((name) => publicNames.includes(name))) {
            add(name, await readFile(join(config.publicDir, name)));
          }
          if (publicNames.includes("fonts")) {
            for (const name of (await readdir(join(config.publicDir, "fonts"))).sort()) {
              if (/\.(?:woff2?|ttf|otf)$/.test(name))
                add(`fonts/${name}`, await readFile(join(config.publicDir, "fonts", name)));
            }
          }
        }
        // Keep the public security policy verbatim and append the SW's deployment
        // cache policy in the output, without changing the source public/_headers.
        deploymentHeaders += "\n/offline-assets-sw.js\n  Cache-Control: no-cache\n";
        const assets = [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([url, hash]) => ({ url, hash }));
        const payload = { shell: `/${shellUrl}`, navigationPaths, assets };
        // A font change or a worker policy change is also a release, even with unchanged JS.
        const version = createHash("sha256")
          .update(JSON.stringify(payload))
          .update(runtime)
          .update(deploymentHeaders)
          .digest("hex")
          .slice(0, 24);
        this.emitFile({ type: "asset", fileName: shellName, source: shellBytes });
        this.emitFile({
          type: "asset",
          fileName: "offline-assets-sw.js",
          source: `const OFFLINE_ASSETS = ${JSON.stringify({ version, ...payload })};\n${runtime}`,
        });
        this.emitFile({ type: "asset", fileName: "_headers", source: deploymentHeaders });
      },
    },
  };
}
