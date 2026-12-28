export type OfflineAssetsStatus =
  "idle" | "unsupported" | "registering" | "installing" | "ready" | "update-ready" | "error";
export type OfflineAssetsState = Readonly<{
  status: OfflineAssetsStatus;
  /** A successfully activated release is available for subsequent navigations. */
  available: boolean;
  /** This page is already controlled; first install deliberately does not claim it. */
  controlled: boolean;
  error: string | null;
}>;

// O aviso de versão nova só vale para quem já usou o app antes: na primeira execução (sem marca
// guardada) grava a marca e não avisa. Lido uma vez por carregamento da página.
const SEEN_KEY = "eut:assets-seen";
const usedBefore = (() => {
  try {
    const seen = localStorage.getItem(SEEN_KEY) === "1";
    if (!seen) localStorage.setItem(SEEN_KEY, "1");
    return seen;
  } catch {
    return false;
  }
})();
/** Pode mostrar "versão nova"? Só com uso anterior registrado neste navegador. */
export const canAnnounceUpdate = (): boolean => usedBefore;

let state: OfflineAssetsState = { status: "idle", available: false, controlled: false, error: null };
const listeners = new Set<() => void>();
let registrationPromise: Promise<ServiceWorkerRegistration | null> | undefined;

export const getOfflineAssetsState = (): OfflineAssetsState => state;
export function subscribeOfflineAssets(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: OfflineAssetsState) {
  state = next;
  for (const listener of listeners) listener();
}

/** Call once at startup. Failures are observable and never break application boot.
 * A verified release activates immediately; a page loaded by the previous release
 * reports "update-ready" and only reloads when the person asks. This module never
 * clears storage or unregisters a worker.
 */
export function registerOfflineAssets(): Promise<ServiceWorkerRegistration | null> {
  if (registrationPromise) return registrationPromise;
  if (
    !import.meta.env.PROD ||
    typeof window === "undefined" ||
    !window.isSecureContext ||
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator)
  ) {
    publish({ status: "unsupported", available: false, controlled: false, error: null });
    return Promise.resolve(null);
  }
  publish({ status: "registering", available: false, controlled: !!navigator.serviceWorker.controller, error: null });
  // First install does not claim the page, so a controller change means a new release.
  const loadedBy = navigator.serviceWorker.controller;
  let replaced = false;
  registrationPromise = navigator.serviceWorker
    .register("/offline-assets-sw.js", { scope: "/", updateViaCache: "none" })
    .then((registration) => {
      const refresh = () => {
        const available = registration.active?.state === "activated";
        publish({
          status:
            (replaced || registration.waiting) && loadedBy && usedBefore
              ? "update-ready"
              : registration.installing
                ? "installing"
                : available
                  ? "ready"
                  : "registering",
          available,
          controlled: !!navigator.serviceWorker.controller,
          error: null,
        });
      };
      const watched = new WeakSet<ServiceWorker>();
      const watch = (worker: ServiceWorker | null) => {
        if (!worker || watched.has(worker)) return;
        watched.add(worker);
        worker.addEventListener("statechange", () => {
          if (worker.state === "redundant" && worker === installing) {
            publish({ ...state, status: "error", error: "offline-assets-install-failed" });
          } else refresh();
        });
      };
      let installing = registration.installing;
      watch(installing);
      watch(registration.waiting);
      watch(registration.active);
      registration.addEventListener("updatefound", () => {
        installing = registration.installing;
        watch(installing);
        refresh();
      });
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (loadedBy && navigator.serviceWorker.controller !== loadedBy) replaced = true;
        refresh();
      });
      refresh();
      // register() com o mesmo script não procura versão nova, e a checagem automática do
      // navegador pode demorar: sem isto, quem voltava depois de um deploy seguia na versão
      // guardada por várias visitas. Só o script do worker é baixado nesta checagem.
      if (registration.active && !registration.installing && !registration.waiting)
        void registration.update().catch(() => undefined);
      return registration;
    })
    .catch(() => {
      publish({ ...state, status: "error", error: "offline-assets-registration-failed" });
      registrationPromise = undefined; // An explicit retry is possible after transient failure.
      return null;
    });
  return registrationPromise;
}
