import { defineConfig, loadEnv } from "vite";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { offlineAssetsPlugin } from "./scripts/offlineAssetsPlugin";
import { staticHomePlugin } from "./scripts/staticHomePlugin";

// PUBLIC keys (they appear in the bundle on purpose) that Vite injects at build time. Without them the
// front end renders neither the captcha nor Google sign-in, and since the worker REQUIRES the Turnstile
// token in /register (worker/routes/auth.ts), sign-up would return 422 to everyone. The build stops
// instead of publishing an app nobody can enter.
const BUILD_KEYS = ["VITE_TURNSTILE_SITE_KEY", "VITE_GOOGLE_CLIENT_ID"] as const;

// SPA-only build. The Worker (worker/index.ts) serves the API and the assets in production; in development,
// Vite serves the front end and proxies /api/* to `wrangler dev`.
export default defineConfig(({ command, mode }) => {
  if (command === "build" && mode === "production") {
    const env = loadEnv(mode, process.cwd(), "");
    const missing = BUILD_KEYS.filter((key) => !env[key]);
    if (missing.length > 0) {
      throw new Error(
        `Production build without ${missing.join(" and ")}.\n` +
          `Without these keys the bundle has no captcha and no Google sign-in, and sign-up ` +
          `returns 422 in production.\n` +
          `Create .env.production at the project root (the names are in .env.example) and run again.`,
      );
    }
  }
  return {
    // Staging (`npm run build:staging`): .env.production is not read, so the bundle comes out without the
    // production sitekey and without Google sign-in. Cloudflare's PUBLIC test sitekey, which always passes,
    // goes in its place; the staging Worker has the test secret.
    define:
      mode === "staging"
        ? { "import.meta.env.VITE_TURNSTILE_SITE_KEY": JSON.stringify("1x00000000000000000000AA") }
        : undefined,
    plugins: [react(), tailwindcss(), staticHomePlugin(), offlineAssetsPlugin()],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
      },
    },
    build: {
      outDir: "dist",
      // A production sourcemap would expose the whole source publicly. Dev/preview do not depend on this.
      sourcemap: false,
      rollupOptions: {
        output: {
          // Separates libraries from app code: the vendor chunk rarely changes, so the browser cache survives
          // deploys and the app chunk drops to less than half.
          manualChunks: {
            vendor: [
              "react",
              "react-dom",
              "react-dom/client",
              "@tanstack/react-query",
              "i18next",
              "react-i18next",
              "zustand",
            ],
          },
        },
      },
    },
    server: {
      proxy: {
        "/api": {
          target: "http://localhost:8787",
          changeOrigin: true,
        },
      },
    },
  };
});
