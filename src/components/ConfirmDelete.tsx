// src/components/ConfirmDelete.tsx — confirmação inline em DOIS TOQUES para destruição (CONTRIBUTING.md:
// `confirm()` nativo é proibido; toda deleção pede confirmação inline, no padrão da lixeira de
// Tarefas). Um ✕ que, ao ser tocado, vira "Apagar / Cancelar" ali mesmo. Auto-desarma sozinho e
// ao clicar fora — nunca fica "armado" esperando um clique perdido.
//
// O wrapper é `display:contents` por padrão (some da árvore de layout): o ✕ herda a classe/posição
// do site (`triggerClassName`), então linhas com hover-reveal e alvos ≥44px seguem valendo. Sites
// com posicionamento próprio (ex.: ✕ absoluto de um card) passam `wrapClassName` e reancoram no CSS.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./ConfirmDelete.css";

export function ConfirmDelete({
  onConfirm,
  label,
  question,
  confirmLabel,
  altLabel,
  onAlt,
  triggerClassName,
  triggerLabel,
  wrapClassName,
  tone = "danger",
}: {
  onConfirm: () => void;
  /** Segunda saída, quando "apagar" tem MAIS DE UM destino honesto para o que estava dentro
   *  (ex.: excluir a seção soltando as tarefas, ou levando-as junto). Sem isto o app decide
   *  sozinho pela pessoa — e foi assim que nasceu o pedido de "um pop-up perguntando". */
  altLabel?: string;
  onAlt?: () => void;
  /** aria-label/title do gatilho ✕ (o que a ação apaga) */
  label: string;
  /** pergunta curta ao armar (default: common.deleteConfirm) */
  question?: string;
  /** rótulo do botão que confirma o perigo (default: common.delete) */
  confirmLabel?: string;
  /** classe do ✕ — herda posição/hover/alvo-de-toque do site */
  triggerClassName?: string;
  /** TEXTO do gatilho no lugar do ✕ (ex.: "Apagar conta…" — gatilho calmo, não ícone punitivo) */
  triggerLabel?: string;
  /** classe do wrapper — só onde o ✕ tinha posicionamento próprio (ex.: absoluto) */
  wrapClassName?: string;
  /** "neutral" p/ ações significativas mas NÃO destrutivas (adotar rotina, deslogar) — sem vermelho */
  tone?: "danger" | "neutral";
}) {
  const { t } = useTranslation();
  const [armed, setArmed] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  // Auto-desarma só por TEMPO (5s) — nunca fica "armado" pra sempre esperando um clique perdido.
  // Não existe mais um listener de "clicar fora" aqui: ele competia com o clique em Apagar/Cancelar
  // (mousedown OU click num document-listener corre numa janela onde às vezes o React ainda não
  // tinha processado o clique do próprio botão, e o outside-click desarmava primeiro — o clique em
  // "Apagar" engolido, sem apagar nada). Quando ConfirmDelete mora dentro de um ObjectMenu, o
  // outside-click DA CASCA (fechar o painel inteiro) já cobre "cliquei fora" — clicar fora fecha
  // tudo, incluindo este componente armado junto.
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 5000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <span className={`eut-cd${wrapClassName ? " " + wrapClassName : ""}`} ref={ref}>
      {armed ? (
        <span className="eut-cd-confirm">
          <span className="eut-cd-q">{question ?? t("common.deleteConfirm")}</span>
          <button
            type="button"
            className={`eut-cd-yes${tone === "neutral" ? "" : " danger"}`}
            onClick={() => {
              setArmed(false);
              onConfirm();
            }}
          >
            {confirmLabel ?? t("common.delete")}
          </button>
          {altLabel && onAlt && (
            <button
              type="button"
              className="eut-cd-yes"
              onClick={() => {
                setArmed(false);
                onAlt();
              }}
            >
              {altLabel}
            </button>
          )}
          <button type="button" className="eut-cd-no" onClick={() => setArmed(false)}>
            {t("common.cancel")}
          </button>
        </span>
      ) : (
        <button
          type="button"
          className={`${triggerLabel ? "eut-cd-text" : "eut-cd-x"}${triggerClassName ? " " + triggerClassName : ""}`}
          aria-label={label}
          title={label}
          onClick={() => setArmed(true)}
        >
          {triggerLabel ?? "✕"}
        </button>
      )}
    </span>
  );
}
