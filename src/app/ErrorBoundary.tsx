// src/app/ErrorBoundary.tsx: LAST-resort safety net. Without it, any unhandled render error (on ANY screen,
// including the landing) turns the tab blank with no way out. Here it becomes a calm screen with "reload", in the
// brand's tone. It deliberately does NOT depend on i18n (the error may be in it): texts come from a minimal map and
// styles are shared with the 404 state, with the language read from the localStorage the rest of the app already
// uses. It does not replace local handling: it is the floor.
import { Component, type ReactNode, type ErrorInfo } from "react";
import "./globalStates.css";

interface Props {
  children: ReactNode;
}
interface State {
  hasError: boolean;
}

const COPY: Record<string, { title: string; text: string; btn: string }> = {
  pt: { title: "Algo saiu do lugar.", text: "Tente recarregar a página para continuar.", btn: "Recarregar" },
  en: { title: "Something slipped.", text: "Try reloading the page to continue.", btn: "Reload" },
  es: { title: "Algo se salió de lugar.", text: "Prueba a recargar la página para continuar.", btn: "Recargar" },
  fr: { title: "Quelque chose a déraillé.", text: "Rechargez la page pour continuer.", btn: "Recharger" },
  it: { title: "Qualcosa è andato storto.", text: "Ricarica la pagina per continuare.", btn: "Ricarica" },
  de: { title: "Etwas ist verrutscht.", text: "Laden Sie die Seite neu, um fortzufahren.", btn: "Neu laden" },
};

function pickCopy() {
  let lng = "en";
  try {
    lng = (localStorage.getItem("eut:locale") || document.documentElement.lang || "en").slice(0, 2);
  } catch {
    /* localStorage can fail (private mode): falls back to the default */
  }
  return COPY[lng] ?? COPY.en;
}

/**
 * The calm error screen with "Reload" (6 languages, without depending on i18n). It is also the default route error:
 * a screen that failed to download lands here instead of loading forever.
 */
export function ErrorFallback() {
  const c = pickCopy();
  return (
    <div className="eut-global-state" role="alert">
      <section className="eut-global-state-panel">
        <p className="eut-global-state-code" aria-hidden="true">
          eutimea
        </p>
        <h1>{c.title}</h1>
        <p>{c.text}</p>
        <button className="eut-global-state-action" type="button" onClick={() => window.location.reload()}>
          {c.btn}
        </button>
      </section>
    </div>
  );
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // No telemetry (privacy Level A): only the local console of the device that broke.
    console.error("render error:", error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return <ErrorFallback />;
  }
}
