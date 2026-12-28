// src/features/today/ReformNotice.tsx: 2026-11 redesign notice for those who have data stored in a removed tool
// (Notebook, Finance, Reading, Workout…). In Today it is a window over the screen: it says what was removed, until
// when the data is kept and downloads the copy right there. The close button only unlocks after a few seconds, so
// the person reads. Dismissing records on the account (hints_seen) and applies on every device. In Settings
// (`inline`) the same text stays fixed, next to the export, until the date passes. An account without that data
// sees nothing.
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
  // Only asks the server while the notice can appear; the answer is a yes or no.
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
      // Esc only closes after the reading time; closing via Esc also records the dismissal.
      onCancel={(event) => {
        event.preventDefault();
        if (left === 0) close();
      }}
    >
      {content}
    </dialog>
  );
}
