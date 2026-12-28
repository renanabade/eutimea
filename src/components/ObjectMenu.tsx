// src/components/ObjectMenu.tsx — o menu "⋯" por objeto: a gramática ÚNICA de gestão do app
// (decisão do autor 2026-07-25, no lugar do modo Editar — que tinha virado duas linguagens
// diferentes sob o mesmo botão e deixava buracos: renomear fonte não existia em lugar nenhum,
// fonte solta não podia ser apagada). Modelado no ⋯ do Caderno (NodeRow), o padrão mais maduro
// do app: um gatilho SEMPRE visível (nunca só-no-hover — regra do CONTRIBUTING.md), um painel pequeno
// com ações diretas, renomear inline, apagar em dois toques via ConfirmDelete.
//
// `children` pode ser um nó ou uma função (close) => nó — ações que devem fechar o painel
// chamam close() depois de disparar a mutação.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { pushBackLayer } from "@/lib/backLayers";
import "./ObjectMenu.css";

export function ObjectMenu({
  ariaLabel,
  renameValue,
  onRename,
  children,
}: {
  /** o que este menu gerencia (ex.: "Opções · Saúde") — leitor de tela e title */
  ariaLabel: string;
  /** valor atual do nome; junto com onRename habilita a linha "Renomear" (input inline) */
  renameValue?: string;
  onRename?: (next: string) => void;
  children?: ReactNode | ((close: () => void) => ReactNode);
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [availableHeight, setAvailableHeight] = useState<number>();
  const [constrainHeight, setConstrainHeight] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({ visibility: "hidden" });

  const close = () => {
    setOpen(false);
    setRenaming(false);
  };

  // "fora fecha": ouve `click` (não `mousedown`). `mousedown` dispara ANTES do `click` do próprio
  // alvo — um listener nativo em `document` nessa fase corria numa janela onde o clique que estava
  // prestes a confirmar (Apagar/Cancelar) ainda não tinha passado pelo dispatch do React, e o
  // outside-click fechava o menu primeiro, engolindo o clique (bug real: apagar fechava o painel
  // sem apagar). `click` no bubble só chega em `document` DEPOIS que o próprio alvo (e seu onClick
  // do React) já rodou, então uma ação legítima sempre vence antes de qualquer fechamento.
  //
  // O toque fora só fecha: é engolido na captura, antes de chegar ao que estava embaixo. Sem isso,
  // fechar o menu tocando ao lado abria a Área vizinha. Cliques DENTRO do menu seguem como acima.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current && !rootRef.current.contains(target) && !panelRef.current?.contains(target)) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("click", onDown, true);
    document.addEventListener("keydown", onKey);
    // O voltar do Android fecha só o menu.
    const releaseBack = pushBackLayer(close);
    return () => {
      releaseBack();
      document.removeEventListener("click", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // No último card não existe tela abaixo para o popover ocupar. Abrir para cima mantém o
  // documento parado (sem criar uma faixa de scroll que a pessoa teria de perseguir).
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = rootRef.current?.querySelector<HTMLElement>(".eut-omenu-btn");
      const panel = panelRef.current;
      if (!trigger || !panel) return;
      const rect = trigger.getBoundingClientRect();
      // no celular a barra de abas cobre o rodapé: o menu não conta com esse espaço
      const nav = document.querySelector<HTMLElement>(".eut-bottomnav")?.getBoundingClientRect().height ?? 0;
      const below = Math.max(0, window.innerHeight - nav - rect.bottom - 8);
      const above = Math.max(0, rect.top - 8);
      const contentHeight = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;
      const placeAbove = below < contentHeight && above > below;
      const available = Math.max(44, placeAbove ? above : below);
      // alinhado à direita do "⋯"; se não couber até a borda esquerda, encosta nela
      const horizontal: CSSProperties =
        rect.right - panel.offsetWidth < 8 ? { left: 8 } : { right: Math.max(8, window.innerWidth - rect.right) };
      setPosition(
        placeAbove
          ? { ...horizontal, bottom: window.innerHeight - rect.top + 4 }
          : { ...horizontal, top: rect.bottom + 4 },
      );
      setAvailableHeight(available);
      setConstrainHeight(contentHeight > available);
    };
    const frame = requestAnimationFrame(place);
    const observer = new ResizeObserver(place);
    if (panelRef.current) observer.observe(panelRef.current);
    window.addEventListener("resize", place);
    // o painel mora no body: rolar a tela o deixaria solto, longe do "⋯"
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", close, { capture: true });
    };
  }, [open]);

  const commitRename = () => {
    const next = draft.trim();
    if (next && next !== renameValue && onRename) onRename(next);
    close();
  };

  return (
    <span className="eut-omenu" ref={rootRef}>
      <button
        type="button"
        className="eut-omenu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={ariaLabel}
        onClick={(e) => {
          // o gatilho costuma morar SOBRE um card-link — abrir o menu nunca navega
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
          setRenaming(false);
        }}
      >
        ⋯
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="eut-omenu-panel"
            style={
              {
                ...position,
                "--object-menu-max-height": availableHeight === undefined ? undefined : `${availableHeight}px`,
                "--object-menu-overflow": constrainHeight ? "auto" : "visible",
              } as CSSProperties
            }
            role="menu"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {renaming ? (
              <input
                autoFocus
                className="eut-omenu-input"
                value={draft}
                aria-label={t("source.renameItem")}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setRenaming(false);
                  }
                }}
              />
            ) : (
              <>
                {onRename && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      setDraft(renameValue ?? "");
                      setRenaming(true);
                    }}
                  >
                    {t("source.renameItem")}
                  </button>
                )}
                {typeof children === "function" ? children(close) : children}
              </>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}
