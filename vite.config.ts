import { defineConfig, loadEnv } from "vite";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { offlineAssetsPlugin } from "./scripts/offlineAssetsPlugin";
import { staticHomePlugin } from "./scripts/staticHomePlugin";

// Chaves PÚBLICAS (aparecem no bundle de propósito) que o Vite injeta em tempo de build.
// Faltando, o front não renderiza o captcha nem o "entrar com Google" — e como o worker
// EXIGE o token do Turnstile no /register (worker/routes/auth.ts), o cadastro passa a
// devolver 422 pra todo mundo, sem alternativa. Foi o que aconteceu: o deploy de
// 2026-08-12 saiu de uma máquina onde o .env.production ainda não existia, e
// o build não disse uma palavra. Agora ele para em vez de publicar um app sem entrada.
const CHAVES_DE_BUILD = ["VITE_TURNSTILE_SITE_KEY", "VITE_GOOGLE_CLIENT_ID"] as const;

// SPA-only build. O Worker (worker/index.ts) serve a API e os assets em produção;
// em dev, Vite serve o front e faz proxy de /api/* para o `wrangler dev`.
export default defineConfig(({ command, mode }) => {
  if (command === "build" && mode === "production") {
    const env = loadEnv(mode, process.cwd(), "");
    const faltando = CHAVES_DE_BUILD.filter((chave) => !env[chave]);
    if (faltando.length > 0) {
      throw new Error(
        `Build de produção sem ${faltando.join(" e ")}.\n` +
          `Sem essas chaves o bundle sai sem captcha e sem "entrar com Google", e o cadastro ` +
          `devolve 422 em produção.\n` +
          `Crie o .env.production na raiz do projeto (os nomes estão em .env.example) e rode de novo.`,
      );
    }
  }
  return {
    // Staging (`npm run build:staging`): o .env.production não é lido, então o bundle sai sem a
    // sitekey de produção (travada em eutimea.com) e sem o "entrar com Google". No lugar entra a
    // sitekey PÚBLICA de teste do Cloudflare, que sempre passa; o Worker de staging tem a secret de teste.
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
      // B4 (análise 2026-07-18): sourcemap em produção expunha a fonte inteira (2.7MB de .map
      // público — ruim pra postura de privacidade). Dev/preview não dependem disto.
      sourcemap: false,
      rollupOptions: {
        output: {
          // separa as libs do código do app: o vendor quase nunca muda → cache do navegador
          // sobrevive aos deploys; o chunk do app cai pra menos da metade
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
