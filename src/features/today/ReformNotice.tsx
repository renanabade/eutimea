// src/features/today/ReformNotice.tsx — aviso da reforma de 2026-11 para quem tem dado guardado numa
// ferramenta que saiu (Caderno, Financeiro, Leitura, Treino…). No Hoje é uma janela por cima da
// tela: diz o que saiu, até quando os dados ficam guardados e baixa a cópia ali mesmo. O botão de
// fechar só libera depois de alguns segundos, para a pessoa ler. Dispensar grava na conta
// (hints_seen) e vale em todo aparelho. Nos Ajustes (`inline`) o mesmo texto fica fixo, junto da
// exportação, até a data passar. Conta sem esses dados não vê nada.
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { RETIRED_DATA_EXPORT_UNTIL } from "@shared/retiredTools";
import { api } from "@/lib/api";
import { useAuth, useExportData } from "@/lib/auth";
import { useAccountHint } from "@/lib/accountHints";
import { useOverlayPresence } from "@/lib/overlayPresence";
import styles from "./reformNotice.module.css";

export const REFORM_NOTICE_HINT = "reform-2026-11-export";
const WAIT_SECONDS = 8;

export function useRetiredDataQuery(userId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["retired-data", userId],
    enabled: !!userId && enabled,
    staleTime: Infinity,
    queryFn: () => api.get<{ has: boolean }>("/auth/retired-data"),
  });
}

export function ReformNotice({ inline = false }: { inline?: boolean }) {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const hint = useAccountHint(REFORM_NOTICE_HINT);
  const exportData = useExportData();
  const dialog = useRef<HTMLDialogElement>(null);
  const [left, setLeft] = useState(WAIT_SECONDS);
  const wanted = !!user && (inline || !hint.seen);
  // Só pergunta ao servidor enquanto o aviso pode aparecer; a resposta é um sim ou não.
  const retired = useRetiredDataQuery(user?.id, wanted);
  const open = wanted && !!retired.data?.has;
  const modal = open && !inline;
  useOverlayPresence(modal);

  useEffect(() => {
    if (!modal) return;
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    const timer = window.setInterval(() => setLeft((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [modal]);

  if (!open) return null;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(`${RETIRED_DATA_EXPORT_UNTIL}T12:00:00Z`),
  );
  const close = () => {
    dialog.current?.close();
    hint.dismiss();
  };
  const content = (
    <>
      <p className={styles.title} id="reform-notice-title">
        {t("reform.notice.title")}
      </p>
      <p className={styles.body}>{t("reform.notice.body")}</p>
      <p className={styles.deadline}>{t("reform.notice.deadline", { date })}</p>
      <div className={styles.actions}>
        <button
          type="button"
          className="eut-btn-solid"
          disabled={exportData.isPending}
          onClick={() => exportData.mutate()}
        >
          {exportData.isPending ? t("reform.notice.exporting") : t("reform.notice.export")}
        </button>
        {!inline && (
          <button type="button" className={styles.dismiss} disabled={left > 0} onClick={close}>
            {left > 0 ? t("reform.notice.wait", { seconds: left }) : t("reform.notice.dismiss")}
          </button>
        )}
      </div>
      <p className={styles.status} role="status">
        {exportData.isSuccess
          ? t("reform.notice.exported")
          : exportData.isError
            ? t("reform.notice.exportError")
            : inline
              ? ""
              : t("reform.notice.later")}
      </p>
    </>
  );
  if (inline)
    return (
      <section className={styles.notice} aria-labelledby="reform-notice-title">
        {content}
      </section>
    );
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="reform-notice-title"
      // Esc só fecha depois do tempo de leitura; fechar por Esc também grava a dispensa.
      onCancel={(event) => {
        event.preventDefault();
        if (left === 0) close();
      }}
    >
      {content}
    </dialog>
  );
}
