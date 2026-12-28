// src/features/mod/ModTicketsPanel.tsx — fila de chamados de suporte no painel /mod.
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { SUPPORT_STATUSES, type ModSupportTicketDetail, type SupportStatus } from "@shared/support";
import { SUPPORT_MESSAGE_MAX } from "@shared/limits";
import type { User } from "@shared/types";
import { useModReplyTicket, useModTicketDetail, useModTickets, useModUpdateTicketStatus } from "@/lib/mod";

const FILTER_OPTIONS: readonly (SupportStatus | "all")[] = [
  "all",
  "open",
  "in_progress",
  "waiting_user",
  "resolved",
  "closed",
];

function formatStamp(iso: string | null, locale: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatContext(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const parts = Object.entries(data)
      .filter(([, value]) => value !== null && value !== undefined && value !== "")
      .map(([key, value]) => `${key}: ${String(value)}`);
    return parts.length > 0 ? parts.join(" · ") : null;
  } catch {
    return raw;
  }
}

export function ModTicketsPanel({ user }: { user: User }) {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState<SupportStatus | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState("");
  const [replyStatus, setReplyStatus] = useState<SupportStatus>("waiting_user");
  const [notifyEmail, setNotifyEmail] = useState(false);

  const tickets = useModTickets(user, filter);
  const detail = useModTicketDetail(user, selectedId);
  const reply = useModReplyTicket();
  const updateStatus = useModUpdateTicketStatus();

  const list = tickets.data?.tickets ?? [];
  const counts = tickets.data?.counts;
  const activeId = selectedId && list.some((item) => item.id === selectedId) ? selectedId : (list[0]?.id ?? null);

  useEffect(() => {
    if (activeId !== selectedId) setSelectedId(activeId);
  }, [activeId, selectedId]);

  const currentTicket: ModSupportTicketDetail | undefined = detail.data?.ticket;
  useEffect(() => {
    if (currentTicket) setNotifyEmail(!currentTicket.user_id && !!currentTicket.contact_email);
  }, [currentTicket?.id, currentTicket?.user_id, currentTicket?.contact_email]);

  const handleReply = (event: FormEvent) => {
    event.preventDefault();
    if (!currentTicket || !replyBody.trim() || reply.isPending) return;
    reply.mutate(
      {
        id: currentTicket.id,
        body: replyBody.trim(),
        status: replyStatus,
        notify_email: notifyEmail,
      },
      {
        onSuccess: () => {
          setReplyBody("");
        },
      },
    );
  };

  const contextSummary = formatContext(currentTicket?.app_context ?? null);

  return (
    <section className="eut-mod-panel eut-mod-tickets" aria-labelledby="mod-tickets-title">
      <div className="eut-mod-panel-head">
        <div>
          <span className="eut-mod-section-label">{t("mod.tickets.kicker")}</span>
          <h2 id="mod-tickets-title">{t("mod.tickets.title")}</h2>
        </div>
        {counts && <span className="eut-mod-panel-note">{counts.all}</span>}
      </div>

      <div className="eut-mod-ticket-filters" role="group" aria-label={t("mod.tickets.filterLabel")}>
        {FILTER_OPTIONS.map((opt) => (
          <button
            key={opt}
            type="button"
            className="eut-mod-filter-pill"
            aria-pressed={filter === opt}
            onClick={() => setFilter(opt)}
          >
            {opt === "all" ? t("mod.tickets.filterAll") : t(`supportCenter.status.${opt}`)}
            {counts ? ` ${counts[opt]}` : ""}
          </button>
        ))}
      </div>

      {tickets.isLoading && <p className="eut-mod-muted eut-mod-empty-state">{t("mod.loading")}</p>}
      {tickets.isError && (
        <div className="eut-mod-alert" role="alert">
          {t("mod.error")}
        </div>
      )}
      {!tickets.isLoading && !tickets.isError && list.length === 0 && (
        <p className="eut-mod-muted eut-mod-empty-state">{t("mod.tickets.empty")}</p>
      )}

      {list.length > 0 && (
        <div className="eut-mod-tickets-split">
          <ul className="eut-mod-ticket-list">
            {list.map((item) => {
              const who = item.user_display_name || item.contact_name || item.contact_email || t("mod.anonymous");
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="eut-mod-ticket-row"
                    data-active={item.id === activeId ? "1" : undefined}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <div className="eut-mod-ticket-row-top">
                      <span>
                        #{item.protocol} · {t(`supportCenter.cat.${item.category}`)}
                      </span>
                      <span className="eut-mod-status">{t(`supportCenter.status.${item.status}`)}</span>
                    </div>
                    <strong>{item.subject}</strong>
                    <small>
                      {who} · {formatStamp(item.updated_at, i18n.language)}
                    </small>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="eut-mod-ticket-detail">
            {detail.isLoading && <p className="eut-mod-muted">{t("mod.loading")}</p>}
            {currentTicket && (
              <>
                <header className="eut-mod-ticket-detail-head">
                  <div>
                    <span className="eut-mod-ticket-proto">
                      #{currentTicket.protocol} · {t(`supportCenter.cat.${currentTicket.category}`)}
                    </span>
                    <h3>{currentTicket.subject}</h3>
                    <p className="eut-mod-meta">
                      {currentTicket.user_display_name || currentTicket.contact_name || t("mod.anonymous")}
                      {currentTicket.contact_email ? ` · ${currentTicket.contact_email}` : ""}
                      {!currentTicket.user_id ? ` · ${t("mod.tickets.publicTag")}` : ""}
                    </p>
                    {contextSummary && <p className="eut-mod-meta">{contextSummary}</p>}
                  </div>
                  <label className="eut-mod-status-select">
                    <span>{t("mod.tickets.statusLabel")}</span>
                    <select
                      value={currentTicket.status}
                      disabled={updateStatus.isPending}
                      onChange={(e) =>
                        updateStatus.mutate({
                          id: currentTicket.id,
                          status: e.target.value as SupportStatus,
                        })
                      }
                    >
                      {SUPPORT_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {t(`supportCenter.status.${st}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                </header>

                <ul className="eut-mod-thread">
                  {(detail.data?.messages ?? []).map((msg) => (
                    <li key={msg.id} className="eut-mod-thread-msg" data-role={msg.author_role}>
                      <div className="eut-mod-thread-head">
                        <strong>
                          {msg.author_role === "support"
                            ? t("supportCenter.role.support")
                            : currentTicket.user_display_name ||
                              currentTicket.contact_name ||
                              t("mod.tickets.userLabel")}
                        </strong>
                        <time dateTime={msg.created_at}>{formatStamp(msg.created_at, i18n.language)}</time>
                      </div>
                      <p className="eut-mod-text">{msg.body}</p>
                    </li>
                  ))}
                </ul>

                <form className="eut-mod-reply-form" onSubmit={handleReply}>
                  <textarea
                    value={replyBody}
                    onChange={(e) => {
                      setReplyBody(e.target.value);
                      if (reply.isError || reply.isSuccess) reply.reset();
                    }}
                    placeholder={t("mod.tickets.replyPlaceholder")}
                    maxLength={SUPPORT_MESSAGE_MAX}
                    rows={3}
                  />
                  <div className="eut-mod-reply-controls">
                    <label className="eut-mod-reply-status">
                      <span>{t("mod.tickets.nextStatus")}</span>
                      <select value={replyStatus} onChange={(e) => setReplyStatus(e.target.value as SupportStatus)}>
                        {SUPPORT_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {t(`supportCenter.status.${st}`)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {currentTicket.contact_email && (
                      <label className="eut-mod-reply-email">
                        <input
                          type="checkbox"
                          checked={notifyEmail}
                          onChange={(e) => setNotifyEmail(e.target.checked)}
                        />
                        <span>{t("mod.tickets.notifyEmail")}</span>
                      </label>
                    )}
                    <button type="submit" className="eut-btn-solid" disabled={!replyBody.trim() || reply.isPending}>
                      {reply.isPending ? t("supportCenter.sending") : t("mod.tickets.sendReply")}
                    </button>
                  </div>
                  {reply.isSuccess && (
                    <p className="eut-mod-meta" role="status">
                      {reply.data.emailed ? t("mod.tickets.repliedAndEmailed") : t("mod.tickets.replied")}
                    </p>
                  )}
                  {reply.isError && (
                    <p className="eut-mod-alert" role="alert">
                      {t("mod.error")}
                    </p>
                  )}
                </form>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
