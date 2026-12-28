import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "@/components/Sheet";
import { useSendSuggestion } from "@/lib/suggestions";
import { ApiError } from "@/lib/api";
import styles from "./AssistantFeedback.module.css";

export function AssistantFeedback() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false),
    [text, setText] = useState("");
  const send = useSendSuggestion();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          send.reset();
          setOpen(true);
        }}
      >
        {t("assistant.feedback.open")}
      </button>
      {open && (
        <Sheet label={t("assistant.feedback.open")} onClose={() => setOpen(false)} className={styles.sheet}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!text.trim() || send.isPending) return;
              send.mutate({ text: "[Assistente] " + text.trim() }, { onSuccess: () => setText("") });
            }}
          >
            <div className={styles.heading}>
              <h2>{t("assistant.feedback.open")}</h2>
              <button type="button" onClick={() => setOpen(false)}>
                {t("common.close")}
              </button>
            </div>
            <p id="assistant-feedback-privacy">{t("assistant.feedback.lead")}</p>
            <textarea
              autoFocus
              rows={6}
              maxLength={1900}
              disabled={send.isPending}
              value={text}
              aria-label={t("assistant.feedback.open")}
              aria-describedby="assistant-feedback-privacy"
              onChange={(event) => {
                setText(event.target.value);
                send.reset();
              }}
            />
            <div className={styles.footer}>
              <span role="status">
                {send.isSuccess
                  ? t("suggest.sent")
                  : send.isError
                    ? t(
                        send.error instanceof ApiError && send.error.message === "daily_limit"
                          ? "suggest.limit"
                          : "suggest.error",
                      )
                    : ""}
              </span>
              <button type="submit" disabled={!text.trim() || send.isPending}>
                {t(send.isPending ? "suggest.sending" : "suggest.send")}
              </button>
            </div>
          </form>
        </Sheet>
      )}
    </>
  );
}
