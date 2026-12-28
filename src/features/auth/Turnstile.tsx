// src/features/auth/Turnstile.tsx — widget do Cloudflare Turnstile no registro.
// SÓ existe quando o build tem VITE_TURNSTILE_SITE_KEY (o LoginPage guarda a renderização);
// o script de challenges.cloudflare.com carrega sob demanda, 1×, na primeira montagem.
// A decisão real é sempre do worker (TURNSTILE_SECRET_KEY) — a UI só colhe o token.

import { useEffect, useImperativeHandle, useRef, type Ref } from "react";

interface TurnstileApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId: string) => void;
}

/** O que o pai pode pedir ao widget: `reset()` limpa o desafio resolvido (token é
 * single-use — depois de um registro que falhou, o token antigo já não vale nada). */
export interface TurnstileHandle {
  reset: () => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null; // próxima montagem tenta de novo
      reject(new Error("turnstile_script_failed"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export function Turnstile({
  siteKey,
  action,
  onToken,
  onLoadError,
  onChallengeError,
  language,
  ref,
}: {
  siteKey: string;
  /** `waitlist` e `support` têm ações próprias: o worker confere a ação junto com o hostname,
   *  então token de um formulário não vale no outro. */
  action: "register" | "login" | "waitlist" | "support";
  /** token novo, ou null quando expira/falha (o submit manda o que houver). */
  onToken: (token: string | null) => void;
  /** o script não carregou (bloqueador de anúncio é a causa comum) — sem isso, o cadastro
   *  segue sem widget e só falha no submit com "captcha_failed", sem pista de por quê. */
  onLoadError?: () => void;
  /** o widget carregou, mas o desafio falhou ("Verifying…" sem fim): a UI oferece tentar de novo. */
  onChallengeError?: () => void;
  /** idioma do texto do widget (o padrão do Turnstile segue o navegador, muitas vezes em inglês). */
  language?: string;
  ref?: Ref<TurnstileHandle>;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;
  const onChallengeErrorRef = useRef(onChallengeError);
  onChallengeErrorRef.current = onChallengeError;
  const widgetIdRef = useRef<string | undefined>(undefined);

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (widgetIdRef.current) window.turnstile?.reset(widgetIdRef.current);
      onTokenRef.current(null); // o token antigo morreu junto com o desafio
    },
  }));

  useEffect(() => {
    let cancelled = false;

    loadScript()
      .then(() => {
        if (cancelled || !holder.current || !window.turnstile) return;
        // tema acompanha o data-mode atual (applyTheme mantém o atributo resolvido)
        const mode = document.documentElement.getAttribute("data-mode");
        widgetIdRef.current = window.turnstile.render(holder.current, {
          sitekey: siteKey,
          action,
          theme: mode === "light" ? "light" : "dark",
          ...(language ? { language } : {}),
          "refresh-expired": "auto",
          callback: (token: string) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => {
            onTokenRef.current(null);
            (onChallengeErrorRef.current ?? onLoadErrorRef.current)?.();
          },
        });
      })
      .catch(() => {
        // script inacessível (bloqueador de anúncio é a causa mais comum): sem isso, o
        // registro seguia sem widget e só falhava no submit com "captcha_failed" — loop
        // sem causa nem saída. Com onLoadError, a UI mostra uma saída de verdade.
        onLoadErrorRef.current?.();
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current) {
        window.turnstile?.remove(widgetIdRef.current);
        widgetIdRef.current = undefined;
      }
    };
  }, [siteKey, action, language]);

  return <div ref={holder} className="eut-login-turnstile" />;
}
