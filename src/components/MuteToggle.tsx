// "Do not notify" for an item (#73). It lives in the item's own editor; re-enabling uses the same control.
import { useTranslation } from "react-i18next";
import { useNotificationMutes, useToggleMute } from "@/lib/notificationMutes";
import styles from "./MuteToggle.module.css";

export function MuteToggle({ itemKey, label }: { itemKey: string; label?: string }) {
  const { t } = useTranslation();
  const mutes = useNotificationMutes(),
    toggle = useToggleMute();
  const muted = mutes.data?.has(itemKey) ?? false;
  return (
    <label className={styles.toggle}>
      <input
        type="checkbox"
        checked={muted}
        disabled={!mutes.data}
        onChange={(e) => toggle.mutate({ itemKey, muted: e.target.checked })}
      />
      <span>{label ?? t("notifications.muteItem")}</span>
    </label>
  );
}
