// Navegação móvel: cinco destinos com ícone e nome (reforma de 2026-11; antes era só o ícone, e
// quem chegava não sabia o que cada um abria). O Progresso entra na barra porque é para onde a
// sequência leva; Áreas, Busca e Ajustes ficam na fileira de cima (TopNav).
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { CalendarNavIcon, ProgressNavIcon, RhythmNavIcon, TasksNavIcon, TodayNavIcon } from "./NavIcons";
import { useRhythmNavActive } from "./useRhythmNavActive";
import "./nav.css";

/** Campos que abrem o teclado na tela. */
const TYPING =
  'input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="color"], [type="file"]), textarea, [contenteditable="true"]';
/** Quanto a barra espera para voltar depois que o campo perde o foco. */
const RETURN_DELAY_MS = 350;

/** A pessoa está digitando? Volta a false só um pouco depois do foco sair: o toque em "Criar"
 *  tira o foco do campo antes do clique, e a barra que reaparecia na hora ficava sob o dedo e
 *  recebia o clique no lugar do botão. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const editing = () => document.activeElement instanceof Element && document.activeElement.matches(TYPING);
    const onIn = () => {
      window.clearTimeout(timer);
      if (editing()) setTyping(true);
    };
    const onOut = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setTyping(editing()), RETURN_DELAY_MS);
    };
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    onIn();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, []);
  return typing;
}

export function BottomNav() {
  const { t } = useTranslation();
  const rhythmActive = useRhythmNavActive();
  const typing = useTyping();
  return (
    <nav className="eut-bottomnav" data-typing={typing ? "1" : undefined}>
      <Link to="/" className="eut-tab" activeOptions={{ exact: true }} activeProps={{ className: "active" }}>
        <TodayNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.today")}</span>
      </Link>
      <Link
        to="/rhythm"
        className={`eut-tab${rhythmActive ? " active" : ""}`}
        aria-current={rhythmActive ? "page" : undefined}
      >
        <RhythmNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.rhythmShort")}</span>
      </Link>
      <Link to="/tasks" className="eut-tab" activeProps={{ className: "active" }}>
        <TasksNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.tasks")}</span>
      </Link>
      <Link to="/calendar" className="eut-tab" activeProps={{ className: "active" }}>
        <CalendarNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.calendar")}</span>
      </Link>
      <Link to="/statistics" className="eut-tab" activeProps={{ className: "active" }}>
        <ProgressNavIcon size={22} />
        <span className="eut-tab-label">{t("progress.title")}</span>
      </Link>
    </nav>
  );
}
