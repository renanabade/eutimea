import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useUIStore } from "@/lib/store";
import { useAssistantStatus } from "@/lib/assistant";
import { AssistantPanel } from "./AssistantPanel";
import { BrandMark } from "@/components/BrandMark";
import { AssistantFeedback } from "./AssistantFeedback";
import { useAssistantRuntime, type Conversation } from "./assistantRuntime";
import styles from "./assistantConversations.module.css";

function ConversationRow({
  conversation,
  active,
  choose,
}: {
  conversation: Conversation;
  active: boolean;
  choose: () => void;
}) {
  const { t } = useTranslation();
  const { runtime, state } = useAssistantRuntime();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [title, setTitle] = useState(conversation.title);
  const [saving, setSaving] = useState(false);
  const busy =
    state.pending?.conversationId === conversation.id ||
    (state.messages[conversation.id] ?? []).some((m) => m.role === "assistant" && m.state === "pending");
  return (
    <li className={styles.row}>
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim() || saving) return;
            setSaving(true);
            void runtime
              .rename(conversation.id, title.trim())
              .then(() => setEditing(false))
              .catch(() => {})
              .finally(() => setSaving(false));
          }}
        >
          <input
            autoFocus
            aria-label={t("assistant.conversations.rename")}
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <div className={styles.actions}>
            <button type="submit" disabled={!title.trim() || saving}>
              {t("assistant.conversations.save")}
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              {t("assistant.conversations.cancel")}
            </button>
          </div>
        </form>
      ) : (
        <>
          <button
            className={styles.conversation}
            type="button"
            title={conversation.title || undefined}
            aria-current={active ? "true" : undefined}
            onClick={choose}
          >
            <svg
              className={styles.conversationIcon}
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 3.5h12a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H8l-4.5 3v-3A1.5 1.5 0 0 1 2 13V5a1.5 1.5 0 0 1 2-1.5Z" />
            </svg>
            <span className={styles.conversationTitle}>
              {conversation.title || t("assistant.conversations.untitled")}
            </span>
          </button>
          {active ? (
            <div className={styles.actions}>
              <button
                type="button"
                onClick={() => {
                  setTitle(conversation.title);
                  setEditing(true);
                }}
              >
                {t("assistant.conversations.rename")}
              </button>
              <button type="button" disabled={busy} onClick={() => setRemoving(true)}>
                {t("assistant.conversations.delete")}
              </button>
            </div>
          ) : null}
        </>
      )}
      {removing ? (
        <div role="group" aria-label={t("assistant.conversations.delete")} className={styles.confirmation}>
          <p>{t("assistant.conversations.deletePrompt")}</p>
          <div className={styles.actions}>
            <button
              type="button"
              disabled={saving || busy}
              onClick={() => {
                setSaving(true);
                void runtime.remove(conversation.id).catch(() => setSaving(false));
              }}
            >
              {t("assistant.conversations.delete")}
            </button>
            <button type="button" onClick={() => setRemoving(false)}>
              {t("assistant.conversations.cancel")}
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function AssistantSurface({ fullPage = false }: { fullPage?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { runtime, state } = useAssistantRuntime();
  const [showList, setShowList] = useState(false);
  const listId = useId();
  const listToggleRef = useRef<HTMLButtonElement>(null);
  const checkoutOpen = useUIStore((s) => s.assistantCheckoutOpen);
  const status = useAssistantStatus();
  const showOffer = checkoutOpen || (!!status.data && !status.data.access && state.conversations.length === 0);
  useEffect(() => {
    void runtime.refreshList();
    if (state.activeId) void runtime.load(state.activeId);
  }, [runtime]);
  const switchSurface = () => {
    if (fullPage) {
      void navigate({ to: "/" });
      useUIStore.setState({ assistantOpen: true });
    } else {
      useUIStore.setState({ assistantOpen: false });
      void navigate({ to: "/assistant" });
    }
  };
  return (
    <section
      className={`${styles.root} ${fullPage ? styles.page : styles.popup} ${showOffer ? styles.offer : ""}`}
      aria-label={t(showOffer ? "settings.plan.paidName" : "assistant.name")}
    >
      {(fullPage || !showOffer) && (
        <div className={styles.header}>
          {fullPage ? (
            <h1 className={styles.heading}>{t(showOffer ? "settings.plan.paidName" : "assistant.name")}</h1>
          ) : null}
          {!showOffer && (
            <div className={styles.toolbar}>
              <button
                type="button"
                onClick={() => {
                  runtime.newConversation();
                  setShowList(false);
                }}
              >
                {t("assistant.conversations.new")}
              </button>
              <button
                ref={listToggleRef}
                type="button"
                aria-controls={listId}
                aria-expanded={showList}
                aria-pressed={showList}
                onClick={() => {
                  setShowList(!showList);
                  void runtime.refreshList();
                }}
              >
                {t("assistant.conversations.list")}
              </button>
              <AssistantFeedback />
              <button
                className={styles.surfaceSwitch}
                type="button"
                onClick={switchSurface}
                aria-label={t(`assistant.conversations.${fullPage ? "popup" : "fullPage"}`)}
                title={t(`assistant.conversations.${fullPage ? "popup" : "fullPage"}`)}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  {fullPage ? (
                    <>
                      <path d="M8 3v5H3M12 17v-5h5M8 8 3 3m9 9 5 5" />
                    </>
                  ) : (
                    <>
                      <path d="M3 8V3h5m9 9v5h-5M3 3l5 5m4 4 5 5" />
                    </>
                  )}
                </svg>
                <span>{t(`assistant.conversations.${fullPage ? "popup" : "fullPage"}`)}</span>
              </button>
            </div>
          )}
        </div>
      )}
      <div className={`${styles.workspace} ${showList && !showOffer ? styles.listOpen : ""}`}>
        {!showOffer && (
          <aside id={listId} className={styles.sidebar} aria-label={t("assistant.conversations.list")}>
            <h2 className={styles.listHeading}>{t("assistant.conversations.list")}</h2>
            {!state.conversations.length ? <p>{t("assistant.conversations.empty")}</p> : null}
            <ul>
              {state.conversations.map((conversation) => (
                <ConversationRow
                  key={conversation.id}
                  conversation={conversation}
                  active={conversation.id === state.activeId}
                  choose={() => {
                    void runtime.select(conversation.id);
                    setShowList(false);
                    listToggleRef.current?.focus();
                    useUIStore.setState({ assistantCheckoutOpen: false });
                  }}
                />
              ))}
            </ul>
            {state.nextCursor ? (
              <button type="button" onClick={() => void runtime.refreshList(true)}>
                {t("assistant.conversations.more")}
              </button>
            ) : null}
            {state.error ? (
              <button type="button" onClick={() => void runtime.refreshList()}>
                {t("assistant.conversations.reload")}
              </button>
            ) : null}
          </aside>
        )}
        <div className={styles.panel}>
          {state.loading ? (
            <div className={styles.loading} role="status">
              <BrandMark className={styles.loadingMark} />
              <p>{t("common.loading")}</p>
            </div>
          ) : (
            <AssistantPanel />
          )}
        </div>
      </div>
    </section>
  );
}
export function AssistantPage() {
  // The offer and the checkout return apply to this visit; on leaving the page, the next one opens in the
  // conversation.
  useEffect(() => () => useUIStore.setState({ assistantCheckoutOpen: false, assistantCheckoutReturn: false }), []);
  return <AssistantSurface fullPage />;
}
