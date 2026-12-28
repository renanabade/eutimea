/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Site key pública do Turnstile — presente no build liga o widget no registro. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /** Client ID público do Google Identity Services. */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  /** Client ID público do Google para iOS (Google nativo no iPhone); ausente, o botão não aparece no iOS. */
  readonly VITE_GOOGLE_IOS_CLIENT_ID?: string;
  /** Services ID público do Sign in with Apple na web; presente no build mostra o botão. */
  readonly VITE_APPLE_SERVICES_ID?: string;
  /** Development builds only: a local Worker for the native app ("http://localhost:8787"). */
  readonly VITE_NATIVE_API_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
