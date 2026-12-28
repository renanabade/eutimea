// CalendarFeedsPanel — "Publicar por link": os calendários do eutimea vistos em outros apps (#75).
//
// Somente leitura para fora: o Google Agenda, o Apple Calendar ou o Outlook assinam o link e
// mostram os eventos; quem edita é o eutimea. O link inteiro só existe na hora em que é gerado
// (o servidor guarda o hash), então "Copiar" e "Abrir no app" aparecem logo depois de gerar, e
// "Gerar novo link" fica ao lado de cada link para quando ele se perder ou vazar.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCalendarFeedMutations, useCalendarFeeds, type CalendarFeed } from "@/lib/agenda";
import { formatCalendarShort } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import { fromIso } from "@shared/occurrence";
import type { SourceWithItems } from "@/lib/sources";

function FreshLink({ url }: { url: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="eut-transfer-result">
      <input
        className="eut-input"
        readOnly
        value={url}
        aria-label={t("calendar.feeds.linkLabel")}
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className="eut-field-row">
        <button type="button" className="eut-dialog-save" onClick={() => void copy()}>
          {copied ? t("calendar.feeds.copied") : t("calendar.feeds.copy")}
        </button>
        <a className="eut-transfer-quiet" href={url.replace(/^https?:/, "webcal:")}>
          {t("calendar.feeds.openInApp")}
        </a>
      </div>
      <p className="eut-field-hint">{t("calendar.feeds.onlyNow")}</p>
    </div>
  );
}

function FeedCard({
  feed,
  calendars,
  onUrl,
  url,
}: {
  feed: CalendarFeed;
  calendars: SourceWithItems[];
  onUrl: (id: string, url: string) => void;
  url?: string;
}) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const { update, rotate, remove } = useCalendarFeedMutations();
  const day = (iso: string) => formatCalendarShort(fromIso(iso.slice(0, 10)), i18n.language, temporal);
  const name =
    feed.scope === "all"
      ? t("calendar.feeds.all")
      : (calendars.find((source) => source.id === feed.source_id)?.title ?? t("calendar.feeds.one"));
  const toggle = (sourceId: string) => {
    const next = feed.source_ids.includes(sourceId)
      ? feed.source_ids.filter((id) => id !== sourceId)
      : [...feed.source_ids, sourceId];
    update.mutate({ id: feed.id, source_ids: next });
  };
  return (
    <section className="eut-cal-card eut-transfer-body">
      <strong>{name}</strong>
      <p className="eut-field-hint">
        {t("calendar.feeds.created", { date: day(feed.created_at) })}
        {" · "}
        {feed.last_accessed_on
          ? t("calendar.feeds.lastAccess", { date: day(feed.last_accessed_on) })
          : t("calendar.feeds.neverAccessed")}
      </p>
      {feed.scope === "all" && (
        <fieldset className="eut-transfer-scopes">
          <legend className="eut-field-label">{t("calendar.feeds.which")}</legend>
          {calendars.map((source) => (
            <label key={source.id}>
              <input
                type="checkbox"
                checked={feed.source_ids.includes(source.id)}
                disabled={update.isPending}
                onChange={() => toggle(source.id)}
              />
              <span>
                <strong>{source.title}</strong>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <label className="eut-transfer-row">
        <input
          type="checkbox"
          checked={feed.hide_details}
          disabled={update.isPending}
          onChange={(event) => update.mutate({ id: feed.id, hide_details: event.target.checked })}
        />
        <span className="eut-transfer-row-copy">
          <span className="eut-transfer-row-title">{t("calendar.feeds.hideDetails")}</span>
          <span className="eut-transfer-row-meta">{t("calendar.feeds.hideDetailsHelp")}</span>
        </span>
      </label>
      {url && <FreshLink url={url} />}
      <div className="eut-field-row">
        <button
          type="button"
          className="eut-transfer-quiet"
          disabled={rotate.isPending}
          onClick={() => rotate.mutate(feed.id, { onSuccess: (data) => onUrl(feed.id, data.url) })}
        >
          {t("calendar.feeds.rotate")}
        </button>
        <button
          type="button"
          className="eut-transfer-quiet"
          disabled={remove.isPending}
          onClick={() => remove.mutate(feed.id)}
        >
          {t("calendar.feeds.turnOff")}
        </button>
      </div>
      {(update.isError || rotate.isError || remove.isError) && (
        <p className="eut-dialog-error">{t("calendar.feeds.error")}</p>
      )}
    </section>
  );
}

export function CalendarFeedsPanel({ calendars }: { calendars: SourceWithItems[] }) {
  const { t } = useTranslation();
  const feeds = useCalendarFeeds();
  const { create } = useCalendarFeedMutations();
  const [target, setTarget] = useState<string>("all");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(calendars.map((source) => source.id)));
  const [hide, setHide] = useState(false);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const remember = (id: string, url: string) => setUrls((current) => ({ ...current, [id]: url }));

  const generate = () => {
    const body =
      target === "all"
        ? { scope: "all" as const, source_ids: [...selected], hide_details: hide }
        : { scope: "source" as const, source_id: target, hide_details: hide };
    create.mutate(body, { onSuccess: (data) => remember(data.id, data.url) });
  };

  return (
    <div className="eut-transfer-body">
      <p className="eut-transfer-lede">
        <strong>{t("calendar.mode.readOnlyExport")}</strong>
      </p>
      <p className="eut-transfer-lede">{t("calendar.feeds.lede")}</p>
      {/* O aviso fica sempre à vista, antes de gerar e ao lado dos links. */}
      <p className="eut-transfer-privacy">{t("calendar.feeds.privacy")}</p>

      {(feeds.data?.feeds ?? []).map((feed) => (
        <FeedCard key={feed.id} feed={feed} calendars={calendars} url={urls[feed.id]} onUrl={remember} />
      ))}

      <section className="eut-cal-card eut-transfer-body">
        <strong>{t("calendar.feeds.new")}</strong>
        <fieldset className="eut-transfer-scopes">
          <legend className="eut-sr-only">{t("calendar.feeds.which")}</legend>
          <label>
            <input type="radio" name="feed-target" checked={target === "all"} onChange={() => setTarget("all")} />
            <span>
              <strong>{t("calendar.feeds.all")}</strong>
              <small>{t("calendar.feeds.allHelp")}</small>
            </span>
          </label>
          {calendars.map((source) => (
            <label key={source.id}>
              <input
                type="radio"
                name="feed-target"
                checked={target === source.id}
                onChange={() => setTarget(source.id)}
              />
              <span>
                <strong>{source.title}</strong>
              </span>
            </label>
          ))}
        </fieldset>
        {target === "all" && (
          <fieldset className="eut-transfer-scopes">
            <legend className="eut-field-label">{t("calendar.feeds.which")}</legend>
            {calendars.map((source) => (
              <label key={source.id}>
                <input
                  type="checkbox"
                  checked={selected.has(source.id)}
                  onChange={() =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (next.has(source.id)) next.delete(source.id);
                      else next.add(source.id);
                      return next;
                    })
                  }
                />
                <span>
                  <strong>{source.title}</strong>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="eut-transfer-row">
          <input type="checkbox" checked={hide} onChange={(event) => setHide(event.target.checked)} />
          <span className="eut-transfer-row-copy">
            <span className="eut-transfer-row-title">{t("calendar.feeds.hideDetails")}</span>
            <span className="eut-transfer-row-meta">{t("calendar.feeds.hideDetailsHelp")}</span>
          </span>
        </label>
        {create.isError && <p className="eut-dialog-error">{t("calendar.feeds.error")}</p>}
        <button
          type="button"
          className="eut-dialog-save"
          disabled={create.isPending || (target === "all" && selected.size === 0)}
          onClick={generate}
        >
          {t("calendar.feeds.generate")}
        </button>
      </section>
    </div>
  );
}
