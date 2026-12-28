/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Public Turnstile site key: present in the build, it enables the widget on signup. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /** Public Google Identity Services client ID. */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  /** Public Google client ID for iOS (native Google on iPhone); when absent, the button does not show on iOS. */
  readonly VITE_GOOGLE_IOS_CLIENT_ID?: string;
  /** Public Sign in with Apple Services ID on web; present in the build, it shows the button. */
  readonly VITE_APPLE_SERVICES_ID?: string;
  /** Development builds only: a local Worker for the native app ("http://localhost:8787"). */
  readonly VITE_NATIVE_API_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
