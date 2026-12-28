import { displaySourceTitle } from "@/lib/sourceTitle";
import { useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import styles from "./calendar.module.css";
import { useTranslation } from "react-i18next";
import { swatchLabel } from "@/lib/colorName";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { ObjectMenu } from "@/components/ObjectMenu";
import { useModalA11y } from "@/lib/useModalA11y";
import { SharePanel } from "@/features/source/SharePanel";
import {
  useCalendarSubscriptions,
  useRefreshCalendarSubscription,
  type CalendarSubscriptionStatus,
} from "@/lib/agenda";
import { formatCalendarShort, formatClock } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import {
  useCreateSource,
  useDeleteSource,
  useUpdateSource,
  sourceColor,
  SOURCE_COLORS,
  type SourceWithItems,
} from "@/lib/sources";

const COLORS = SOURCE_COLORS;
const TITLE_ID = "eut-calendar-manager-title";

/** State of a link subscription: when it updated, what failed and what was left out. */
function SubscriptionLine({ subscription }: { subscription: CalendarSubscriptionStatus }) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const when = (iso: string) => {
    const date = new Date(iso);
    const local = `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`;
    return `${formatCalendarShort(date, i18n.language, temporal)} ${formatClock(local, i18n.language, temporal)}`;
  };
  const notes = [
    subscription.last_success_at
      ? t("calendar.subscription.updated", { when: when(subscription.last_success_at) })
      : null,
    subscription.unsupported_count > 0
      ? t("calendar.subscription.unsupported", { count: subscription.unsupported_count })
      : null,
    subscription.truncated ? t("calendar.subscription.truncated") : null,
  ].filter((note): note is string => !!note);
  return (
    <div className="eut-cal-manager-sub">
      <span>
        {t("calendar.subscription.badge")} · {subscription.url_label}
      </span>
      {notes.length > 0 && <span>{notes.join(" · ")}</span>}
      {subscription.last_error && (
        <span className="eut-dialog-error" role="status">
          {t(`calendar.transfer.linkError.${subscription.last_error}`, {
            defaultValue: t("calendar.transfer.linkError.link_unreachable"),
          })}
        </span>
      )}
    </div>
  );
}

function CalendarRow({
  source,
  googleSourceId,
  subscription,
}: {
  source: SourceWithItems;
  googleSourceId: string | null;
  subscription?: CalendarSubscriptionStatus;
}) {
  const { t } = useTranslation();
  const refresh = useRefreshCalendarSubscription();
  const update = useUpdateSource();
  const remove = useDeleteSource();
  const [name, setName] = useState(source.title);
  const [shareOpen, setShareOpen] = useState(false);
  // Only the owner shares; a calendar received by invitation does not generate a new link from here. A link
  // subscription is not shared in this version: the link is the subscriber's secret.
  const canShare = source.shared_role !== "member" && !subscription;

  const saveName = () => {
    const next = name.trim();
    if (!next) {
      setName(source.title);
      return;
    }
    if (next !== source.title) update.mutate({ id: source.id, title: next });
  };

  // The EFFECTIVE color, not the stored one: a calendar without `color` already shows colored in the grid (the
  // default by position), and comparing against raw `source.color` left all seven dots unselected: the picker hid
  // precisely the color in use.
  const current = sourceColor(source);

  return (
    <div className="eut-cal-manager-row" style={{ "--calendar-color": current } as CSSProperties}>
      <label className="eut-cal-manager-visible">
        <input
          type="checkbox"
          checked={!source.hidden}
          onChange={(event) => update.mutate({ id: source.id, hidden: !event.target.checked })}
        />
        <span className="eut-sr-only">{t("calendar.calendars.visible")}</span>
      </label>
      <input
        className="eut-cal-manager-name"
        value={name}
        aria-label={t("calendar.calendars.name")}
        onChange={(event) => setName(event.target.value)}
        onBlur={saveName}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            setName(source.title);
            event.currentTarget.blur();
          }
        }}
      />
      <div className="eut-cal-manager-colors" aria-label={t("areas.color")}>
        {COLORS.map((color, index) => (
          <button
            key={color}
            type="button"
            className="eut-cal-manager-color"
            data-active={current === color ? "1" : "0"}
            aria-pressed={current === color}
            style={{ color }}
            aria-label={swatchLabel(t, color, index)}
            onClick={() => update.mutate({ id: source.id, color })}
          />
        ))}
      </div>
      {googleSourceId === source.id && <span className="eut-cal-manager-google">Google</span>}
      {subscription && <span className="eut-cal-manager-google">{t("calendar.subscription.short")}</span>}
      {/* delete leaves the first level: destroying cannot have the same weight as renaming */}
      <ObjectMenu ariaLabel={t("calendar.calendars.rowActions", { name: displaySourceTitle(source, t) })}>
        {(close) => (
          <>
            {subscription && (
              <button
                type="button"
                className="eut-omenu-item"
                role="menuitem"
                disabled={refresh.isPending}
                onClick={() => {
                  refresh.mutate(source.id);
                  close();
                }}
              >
                {t("calendar.subscription.refresh")}
              </button>
            )}
            {canShare && (
              <button
                type="button"
                className="eut-omenu-item"
                role="menuitem"
                onClick={() => {
                  setShareOpen(true);
                  close();
                }}
              >
                {source.shared_role ? t("share.members") : t("share.share")}
              </button>
            )}
            <ConfirmDelete
              wrapClassName="eut-omenu-del"
              label={subscription ? t("calendar.subscription.remove") : t("calendar.calendars.delete")}
              question={
                subscription ? t("calendar.subscription.removeQuestion") : t("calendar.calendars.deleteQuestion")
              }
              triggerLabel={subscription ? t("calendar.subscription.remove") : t("calendar.calendars.delete")}
              confirmLabel={t("common.delete")}
              onConfirm={() => {
                close();
                remove.mutate(source.id);
              }}
            />
          </>
        )}
      </ObjectMenu>
      {subscription && <SubscriptionLine subscription={subscription} />}
      {googleSourceId === source.id && <p className="eut-cal-manager-sub">{t("calendar.mode.twoWay")}</p>}
      {refresh.isError && (
        <p className="eut-dialog-error eut-cal-manager-sub">{t("calendar.subscription.refreshError")}</p>
      )}
      {shareOpen && canShare && <SharePanel source={source} onLeave={() => setShareOpen(false)} />}
    </div>
  );
}

export function CalendarManagerDialog({
  sources,
  googleSourceId,
  onClose,
}: {
  sources: SourceWithItems[];
  googleSourceId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const create = useCreateSource();
  const subscriptions = useCalendarSubscriptions().data?.subscriptions ?? [];
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const ref = useModalA11y<HTMLDivElement>(onClose, adding ? "adding" : "list");

  const add = async () => {
    const title = name.trim();
    if (!title) return;
    const color = COLORS[sources.length % COLORS.length];
    await create.mutateAsync({ type: "calendar", title, color, category_ids: [] });
    setName("");
    setAdding(false);
  };

  return createPortal(
    <div className={`${styles.page} eut-dialog-backdrop`} onClick={onClose}>
      <div
        ref={ref}
        className="eut-dialog eut-cal-manager"
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="eut-cal-day-head">
          <h2 id={TITLE_ID} className="eut-dialog-title">
            {t("calendar.calendars.title")}
          </h2>
          <button type="button" className="eut-cal-dayclose" aria-label={t("calendar.close")} onClick={onClose}>
            ×
          </button>
        </div>

        <div className="eut-cal-manager-list">
          {sources.map((source) => (
            <CalendarRow
              key={source.id}
              source={source}
              googleSourceId={googleSourceId}
              subscription={subscriptions.find((row) => row.source_id === source.id)}
            />
          ))}
        </div>

        {adding ? (
          <form
            className="eut-cal-manager-addform"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <input
              autoFocus
              className="eut-input"
              value={name}
              maxLength={160}
              placeholder={t("calendar.calendars.namePlaceholder")}
              aria-label={t("calendar.calendars.name")}
              onChange={(event) => setName(event.target.value)}
            />
            <button type="submit" className="eut-dialog-save" disabled={!name.trim() || create.isPending}>
              {t("common.add")}
            </button>
            <button
              type="button"
              className="eut-dialog-cancel"
              onClick={() => {
                setAdding(false);
                setName("");
              }}
            >
              {t("common.cancel")}
            </button>
          </form>
        ) : (
          <button type="button" className="eut-cal-manager-add" onClick={() => setAdding(true)}>
            {t("calendar.calendars.add")}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
