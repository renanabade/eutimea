// src/features/auth/Turnstile.tsx: Cloudflare Turnstile widget on sign-up. It ONLY exists when the build has
// VITE_TURNSTILE_SITE_KEY (LoginPage guards the rendering); the challenges.cloudflare.com script loads on demand,
// once, on first mount. The real decision is always the worker's (TURNSTILE_SECRET_KEY): the UI only collects the
// token.

import { useEffect, useImperativeHandle, useRef, type Ref } from "react";

interface TurnstileApi {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId: string) => void;
}

/**
 * What the parent may ask of the widget: `reset()` clears the solved challenge (the token is single-use: after a
 * failed sign-up, the old token is worthless).
 */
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
      scriptPromise = null; // the next mount tries again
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
  /**
   * `waitlist` and `support` have their own actions: the worker checks the action along with the hostname, so a
   * token from one form is not valid in the other.
   */
  action: "register" | "login" | "waitlist" | "support";
  /** new token, or null when it expires/fails (submit sends whatever there is). */
  onToken: (token: string | null) => void;
  /**
   * the script did not load (an ad blocker is the common cause): without this, sign-up proceeds without the widget
   * and only fails on submit with "captcha_failed", with no clue why.
   */
  onLoadError?: () => void;
  /** the widget loaded, but the challenge failed (endless "Verifying…"): the UI offers to try again. */
  onChallengeError?: () => void;
  /** language of the widget text (Turnstile's default follows the browser, often in English). */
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
      onTokenRef.current(null); // the old token died along with the challenge
    },
  }));

  useEffect(() => {
    let cancelled = false;

    loadScript()
      .then(() => {
        if (cancelled || !holder.current || !window.turnstile) return;
        // theme follows the current data-mode (applyTheme keeps the attribute resolved)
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
        // script unreachable (an ad blocker is the most common cause): without this, sign-up proceeded without the
        // widget and only failed on submit with "captcha_failed", a loop with no cause and no way out. With
        // onLoadError, the UI shows a real way out.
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
