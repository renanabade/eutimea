// src/features/settings/SupportSection.tsx — abertura e acompanhamento de chamados nos Ajustes.
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { SUPPORT_CATEGORIES, type SupportCategory, type SupportTicketSummary } from "@shared/support";
import { SUPPORT_MESSAGE_MAX, SUPPORT_MESSAGE_MIN, SUPPORT_SUBJECT_MAX, SUPPORT_SUBJECT_MIN } from "@shared/limits";
import { ApiError } from "@/lib/api";
import {
  collectSupportContext,
  useCreateSupportTicket,
  useReplySupportTicket,
  useSupportTicketDetail,
  useSupportTickets,
} from "@/lib/support";
import styles from "./supportSection.module.css";

function formatStamp(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function TicketThread({ ticket }: { ticket: SupportTicketSummary }) {
  const { t, i18n } = useTranslation();
  const detail = useSupportTicketDetail(ticket.id);
  const reply = useReplySupportTicket(ticket.id);
  const [body, setBody] = useState("");
  const currentStatus = detail.data?.ticket.status ?? ticket.status;
  const closed = currentStatus === "closed";

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed) return;
    reply.mutate(
      { body: trimmed },
      {
        onSuccess: () => {
          setBody("");
        },
      },
    );
  };

  return (
    <div className={styles.thread}>
      {detail.isLoading && <p className={styles.statusMsg}>{t("common.loading")}</p>}
      {detail.isError && (
        <p className={styles.statusMsg} data-state="err" role="alert">
          {t("supportCenter.loadError")}
        </p>
      )}
      {detail.data && (
        <ul className={styles.messages}>
          {detail.data.messages.map((msg) => (
            <li key={msg.id} className={styles.msg} data-role={msg.author_role}>
              <div className={styles.msgHead}>
                <strong>
                  {msg.author_role === "support" ? t("supportCenter.role.support") : t("supportCenter.role.user")}
                </strong>
                <time dateTime={msg.created_at}>{formatStamp(msg.created_at, i18n.language)}</time>
              </div>
              <p className={styles.msgBody}>{msg.body}</p>
            </li>
          ))}
        </ul>
      )}
      {closed ? (
        <p className={styles.statusMsg}>{t("supportCenter.closedHint")}</p>
      ) : (
        <form className={styles.replyForm} onSubmit={handleSubmit}>
          <textarea
            className={styles.textarea}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (reply.isError) reply.reset();
            }}
            placeholder={t("supportCenter.replyPlaceholder")}
            maxLength={SUPPORT_MESSAGE_MAX}
            rows={3}
            disabled={reply.isPending}
          />
          <div className={styles.foot}>
            <span
              className={styles.statusMsg}
              data-state={reply.isError ? "err" : undefined}
              role={reply.isError ? "alert" : "status"}
            >
              {reply.isError
                ? reply.error instanceof ApiError && reply.error.message === "daily_limit"
                  ? t("supportCenter.errorLimit")
                  : t("supportCenter.replyError")
                : ""}
            </span>
            <button type="submit" className="eut-btn-solid" disabled={!body.trim() || reply.isPending}>
              {reply.isPending ? t("supportCenter.sending") : t("supportCenter.replySend")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function SupportSection() {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<SupportCategory>("bug");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [createdProtocol, setCreatedProtocol] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const tickets = useSupportTickets();
  const create = useCreateSupportTicket();

  const subjectTrimmed = subject.trim();
  const messageTrimmed = message.trim();
  const canSend =
    subjectTrimmed.length >= SUPPORT_SUBJECT_MIN && messageTrimmed.length >= SUPPORT_MESSAGE_MIN && !create.isPending;

  const handleCreate = (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    create.mutate(
      {
        category,
        subject: subjectTrimmed,
        message: messageTrimmed,
        app_context: collectSupportContext(i18n.language),
      },
      {
        onSuccess: ({ ticket }) => {
          setCreatedProtocol(ticket.protocol);
          setSubject("");
          setMessage("");
          setOpen(false);
          setExpandedId(ticket.id);
        },
      },
    );
  };

  const list = tickets.data?.tickets ?? [];
  const createError =
    create.error instanceof ApiError && create.error.message === "daily_limit"
      ? t("supportCenter.errorLimit")
      : t("supportCenter.errorGeneric");

  return (
    <div className={styles.wrap} id="settings-support">
      <div className="eut-settings-row">
        <div className="key">
          <span className="name">{t("supportCenter.title")}</span>
          <span className="hint">{t("supportCenter.lead")}</span>
        </div>
        <button
          type="button"
          className="eut-btn-outline"
          aria-expanded={open}
          onClick={() => {
            setOpen((prev) => !prev);
            if (create.isError) create.reset();
          }}
        >
          {open ? t("supportCenter.closeForm") : t("supportCenter.openForm")}
        </button>
      </div>

      {createdProtocol && (
        <div className={styles.created} role="status">
          <p className={styles.createdTitle}>{t("supportCenter.createdTitle", { protocol: createdProtocol })}</p>
          <p className={styles.createdBody}>{t("supportCenter.createdBody")}</p>
        </div>
      )}

      {open && (
        <form className={styles.form} onSubmit={handleCreate}>
          <div className={styles.field}>
            <span className={styles.label}>{t("supportCenter.categoryLabel")}</span>
            <div className={styles.categories} role="group" aria-label={t("supportCenter.categoryLabel")}>
              {SUPPORT_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={styles.catBtn}
                  aria-pressed={category === cat}
                  onClick={() => setCategory(cat)}
                >
                  {t(`supportCenter.cat.${cat}`)}
                </button>
              ))}
            </div>
          </div>

          <label className={styles.field}>
            <span className={styles.label}>{t("supportCenter.subjectLabel")}</span>
            <input
              type="text"
              className={styles.input}
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                if (create.isError) create.reset();
              }}
              placeholder={t("supportCenter.subjectPlaceholder")}
              maxLength={SUPPORT_SUBJECT_MAX}
              required
            />
          </label>

          <label className={styles.field}>
            <span className={styles.label}>{t("supportCenter.messageLabel")}</span>
            <textarea
              className={styles.textarea}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                if (create.isError) create.reset();
              }}
              placeholder={t("supportCenter.messagePlaceholder")}
              maxLength={SUPPORT_MESSAGE_MAX}
              rows={4}
              required
            />
          </label>

          <div className={styles.foot}>
            <p className={styles.hint}>
              {create.isError ? (
                <span className={styles.statusMsg} data-state="err" role="alert">
                  {createError}
                </span>
              ) : (
                t("supportCenter.minHint", { subjectMin: SUPPORT_SUBJECT_MIN, messageMin: SUPPORT_MESSAGE_MIN })
              )}
            </p>
            <div className={styles.actions}>
              <button type="button" className="eut-btn-outline" onClick={() => setOpen(false)}>
                {t("common.cancel")}
              </button>
              <button type="submit" className="eut-btn-solid" disabled={!canSend}>
                {create.isPending ? t("supportCenter.sending") : t("supportCenter.send")}
              </button>
            </div>
          </div>
        </form>
      )}

      {list.length > 0 && (
        <div className={styles.listWrap}>
          <p className={styles.listTitle}>{t("supportCenter.myTickets", { count: list.length })}</p>
          <ul className={styles.list}>
            {list.map((ticket) => {
              const isOpen = expandedId === ticket.id;
              return (
                <li key={ticket.id} className={styles.ticket}>
                  <button
                    type="button"
                    className={styles.ticketHead}
                    aria-expanded={isOpen}
                    onClick={() => setExpandedId(isOpen ? null : ticket.id)}
                  >
                    <div className={styles.ticketTop}>
                      <span className={styles.badges}>
                        <span className={styles.protocol}>#{ticket.protocol}</span>
                        <span className={styles.catTag}>{t(`supportCenter.cat.${ticket.category}`)}</span>
                      </span>
                      <span className={styles.statusBadge} data-status={ticket.status}>
                        {t(`supportCenter.status.${ticket.status}`)}
                      </span>
                    </div>
                    <span className={styles.subject}>{ticket.subject}</span>
                    <span className={styles.meta}>
                      {t("supportCenter.ticketMeta", {
                        count: ticket.message_count,
                        date: formatStamp(ticket.updated_at, i18n.language),
                      })}
                    </span>
                  </button>
                  {isOpen && <TicketThread ticket={ticket} />}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
