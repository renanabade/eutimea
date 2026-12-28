import { useEffect, useRef } from "react";

interface GoogleAccountsId {
  initialize(options: { client_id: string; callback: (response: { credential?: string }) => void }): void;
  renderButton(element: HTMLElement, options: Record<string, unknown>): void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } };
  }
}

let googleScript: Promise<void> | null = null;
let googleScriptLocale: string | null = null;

function googleLocale(locale: string): string {
  return locale === "pt" ? "pt_BR" : locale;
}

function loadGoogleIdentity(locale: string): Promise<void> {
  const resolvedLocale = googleLocale(locale);
  if (window.google?.accounts?.id && googleScriptLocale === resolvedLocale) return Promise.resolve();
  if (googleScriptLocale !== resolvedLocale) {
    document.querySelector("script[data-eut-google-identity]")?.remove();
    try {
      delete window.google;
    } catch {
      window.google = undefined;
    }
    googleScript = null;
  }
  googleScriptLocale = resolvedLocale;
  googleScript ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://accounts.google.com/gsi/client?hl=${encodeURIComponent(resolvedLocale)}`;
    script.dataset.eutGoogleIdentity = "1";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      googleScript = null;
      reject(new Error("google_identity_script_failed"));
    };
    document.head.appendChild(script);
  });
  return googleScript;
}

export function GoogleSignIn({
  clientId,
  locale,
  disabled,
  onCredential,
  onLoadError,
}: {
  clientId: string;
  locale: string;
  disabled?: boolean;
  onCredential: (credential: string) => void;
  onLoadError?: () => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const callback = useRef(onCredential);
  callback.current = onCredential;
  const loadError = useRef(onLoadError);
  loadError.current = onLoadError;

  useEffect(() => {
    let cancelled = false;
    loadGoogleIdentity(locale)
      .then(() => {
        const api = window.google?.accounts?.id;
        if (cancelled || !api || !holder.current) return;
        api.initialize({
          client_id: clientId,
          callback: ({ credential }) => {
            if (credential) callback.current(credential);
          },
        });
        holder.current.replaceChildren();
        api.renderButton(holder.current, {
          type: "standard",
          theme: "outline",
          size: "large",
          shape: "rectangular",
          text: "continue_with",
          width: 300,
          locale: googleLocale(locale),
        });
      })
      .catch(() => loadError.current?.());
    return () => {
      cancelled = true;
    };
  }, [clientId, locale]);

  return <div className="eut-login-google" ref={holder} aria-disabled={disabled || undefined} />;
}
