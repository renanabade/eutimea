// src/features/share/ShareInbox.tsx: what arrives via Android's "Share" (MainActivity turns the SEND into
// com.eutimea.app://share?text=…). The text comes from another app: nothing is saved on its own. The sheet shows
// the text, lets you edit it and saves it as a task or as a Notebook page.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { Capacitor } from "@capacitor/core";
import { Sheet } from "@/components/Sheet";
import { useAddItem, useCreateSource, useSources } from "@/lib/sources";
import { useActiveScenario } from "@/lib/scenarios";
import { useCreateNotePage } from "@/lib/writing";
import { primaryTaskSource } from "@/features/tasks/primary";
import { PRINCIPAL_TASK_SECTION_ID } from "@/features/tasks/principalSection";
import styles from "./shareInbox.module.css";

const MAX_TEXT = 5000;
const TASK_TITLE_MAX = 200;
const PAGE_TITLE_MAX = 160;

/** Only the share link, with text; any other format is ignored. */
export function readSharedText(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "com.eutimea.app:" || url.hostname !== "share") return null;
    const text = (url.searchParams.get("text") ?? "").trim();
    return text ? text.slice(0, MAX_TEXT) : null;
  } catch {
    return null;
  }
}

/** First line becomes the title; the rest, when present, becomes a note or the body. */
function split(text: string, max: number): { title: string; rest: string } {
  const [first = "", ...lines] = text.trim().split(/\r?\n/);
  const title = first.trim().slice(0, max);
  const overflow = first.trim().length > max ? first.trim().slice(max) : "";
  return { title, rest: [overflow, ...lines].join("\n").trim() };
}

export function ShareInbox() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let alive = true;
    let remove: (() => void) | undefined;
    void (async () => {
      const { App } = await import("@capacitor/app");
      const handle = ({ url }: { url: string }) => {
        const shared = readSharedText(url);
        if (shared) setText(shared);
      };
      const listener = await App.addListener("appUrlOpen", handle);
      if (!alive) {
        void listener.remove();
        return;
      }
      remove = () => void listener.remove();
      const launch = await App.getLaunchUrl();
      if (launch) handle(launch);
    })().catch(() => {});
    return () => {
      alive = false;
      remove?.();
    };
  }, []);
  return text === null ? null : <ShareSheet initial={text} onClose={() => setText(null)} />;
}

function ShareSheet({ initial, onClose }: { initial: string; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sources = useSources();
  const scenario = useActiveScenario();
  const taskSource = primaryTaskSource(sources.data, scenario);
  const addTask = useAddItem("");
  const createBoard = useCreateSource();
  const createPage = useCreateNotePage();
  const [text, setText] = useState(initial);
  const [failed, setFailed] = useState(false);
  const busy = addTask.isPending || createBoard.isPending || createPage.isPending;
  const empty = !text.trim();

  const saveTask = async () => {
    if (empty || busy) return;
    setFailed(false);
    const { title, rest } = split(text, TASK_TITLE_MAX);
    try {
      // With no Tasks board yet, creates the main one, as the source link does (SourceLinks).
      const board =
        taskSource ??
        (
          await createBoard.mutateAsync({
            type: "tasks",
            title: t("tasks.defaultTitle"),
            category_ids: [],
            config: { sections: [{ id: PRINCIPAL_TASK_SECTION_ID, label: t("tasks.principalSection") }] },
          })
        ).source;
      await addTask.mutateAsync({
        targetSourceId: board.id,
        title,
        kind: "task",
        payload: { state: "active", ...(rest ? { note: rest } : {}) },
      });
      onClose();
      void navigate({ to: "/tasks" });
    } catch {
      setFailed(true);
    }
  };
  const savePage = async () => {
    if (empty || busy) return;
    setFailed(false);
    const { title, rest } = split(text, PAGE_TITLE_MAX);
    try {
      const res = await createPage.mutateAsync({ kind: "page", parent_id: null, title, body: rest });
      onClose();
      void navigate({ to: "/writing", search: { page: res.page.id } });
    } catch {
      setFailed(true);
    }
  };
  return (
    <Sheet label={t("share.inbox.title")} onClose={onClose} className={styles.sheet}>
      <h2 className={styles.title}>{t("share.inbox.title")}</h2>
      <label className={styles.field}>
        <span className={styles.label}>{t("share.inbox.text")}</span>
        <textarea
          className={styles.text}
          value={text}
          maxLength={MAX_TEXT}
          rows={5}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {failed && (
        <p className={styles.error} role="alert">
          {t("share.inbox.failed")}
        </p>
      )}
      <div className={styles.actions}>
        <button type="button" className="eut-btn-solid" disabled={empty || busy} onClick={() => void saveTask()}>
          {t("share.inbox.asTask")}
        </button>
        <button type="button" className="eut-btn-outline" disabled={empty || busy} onClick={() => void savePage()}>
          {t("share.inbox.asPage")}
        </button>
        <button type="button" className={styles.cancel} disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}
