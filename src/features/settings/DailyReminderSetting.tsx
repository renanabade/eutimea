// "Daily reminder" in Settings (#73): the habit, the time and one tap to turn it off. In the app the reminder is
// the habit's "Remind at" (scheduled on the device); in the browser, also the web push subscription.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSources, useUpdateItem, type SourceWithItems } from "@/lib/sources";
import { isNativeApp } from "@/lib/native";
import {
  disableWebDailyReminder,
  updateWebDailyReminder,
  webDailyReminderActive,
  webPushSupported,
} from "@/lib/webPush";
import { habitDays } from "@/features/source/ReminderOffer";
import type { SourceItem } from "@shared/types";
import styles from "./DailyReminderSetting.module.css";

function ReminderRow({ source, item, web }: { source: SourceWithItems; item: SourceItem; web: boolean }) {
  const { t } = useTranslation();
  const updateItem = useUpdateItem(source.id);
  const remind = item.payload.remind as string;
  const [busy, setBusy] = useState(false);
  const save = async (payload: Record<string, unknown>, after?: () => Promise<void>) => {
    setBusy(true);
    try {
      await updateItem.mutateAsync({ itemId: item.id, payload });
      await after?.();
    } finally {
      setBusy(false);
    }
  };
  const rest = { ...item.payload };
  delete rest.remind;
  return (
    <li className={styles.row}>
      <span className={styles.name}>{t("dailyReminder.line", { habit: item.title })}</span>
      <input
        type="time"
        step={900}
        aria-label={t("dailyReminder.time", { habit: item.title })}
        value={remind}
        disabled={busy}
        onChange={(e) => {
          const value = e.target.value;
          if (/^\d{2}:\d{2}$/.test(value))
            void save(
              { ...item.payload, remind: value },
              web ? () => updateWebDailyReminder(value, habitDays(item.payload.dow)) : undefined,
            );
        }}
      />
      <button
        type="button"
        className="eut-btn-outline"
        disabled={busy}
        onClick={() => void save(rest, web ? disableWebDailyReminder : undefined)}
      >
        {t("dailyReminder.off")}
      </button>
    </li>
  );
}

export function DailyReminderSetting() {
  const { t } = useTranslation();
  const sources = useSources().data ?? [];
  const native = isNativeApp();
  const [webActive, setWebActive] = useState(false);
  useEffect(() => {
    if (!native) void webDailyReminderActive().then(setWebActive);
  }, [native]);
  const rows = sources
    .filter((s) => s.type === "rhythm" && !s.hidden)
    .flatMap((source) =>
      source.items
        .filter((item) => item.kind !== "anchor" && !item.hidden && typeof item.payload.remind === "string")
        .map((item) => ({ source, item })),
    );
  // In the browser, only the reminder that reaches this device by push is shown.
  if (!native && (!webPushSupported() || !webActive)) return null;
  if (!rows.length) return null;
  return (
    <section className={styles.block} aria-labelledby="daily-reminder-title">
      <h3 id="daily-reminder-title">{t("dailyReminder.title")}</h3>
      <ul>
        {(native ? rows : rows.slice(0, 1)).map(({ source, item }) => (
          <ReminderRow key={item.id} source={source} item={item} web={!native} />
        ))}
      </ul>
    </section>
  );
}
