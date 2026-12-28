// src/app/ErrorBoundary.tsx — rede de segurança de ÚLTIMO recurso. Sem ela, qualquer erro de
// render não-tratado (em QUALQUER tela, incluindo a landing) apaga a aba pra branco, sem saída.
// Aqui vira uma tela calma com "recarregar", no tom da marca. Propositalmente NÃO depende do i18n
// (o erro pode estar nele): textos por um mapa mínimo e estilos compartilhados com o estado 404,
// idioma lido do localStorage que o resto do app já usa. Não substitui tratamento local — é o piso.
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
    /* localStorage pode falhar (modo privado) — cai no default */
  }
  return COPY[lng] ?? COPY.en;
}

/** A tela calma de erro com "Recarregar" (6 idiomas, sem depender do i18n). Também é o erro
 *  padrão das rotas: uma tela que não baixou cai aqui em vez de ficar carregando. */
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
    // Sem telemetria (privacidade Nível A): só o console local do aparelho que quebrou.
    console.error("render error:", error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return <ErrorFallback />;
  }
}
