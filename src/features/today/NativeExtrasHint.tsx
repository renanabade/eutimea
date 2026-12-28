import { Capacitor } from "@capacitor/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { isNativeApp } from "@/lib/native";
import { requestNativeNotificationPermission, useNativeNotificationState } from "@/lib/nativeNotificationsBridge";
import styles from "./nativeExtras.module.css";

// Shown once per device and account, in the app only: the home-screen widgets and the device
// notices are easy to miss otherwise. Account age does not matter (someone moving from the web
// to the app meets them for the first time).
const key = (account: string) => `eut:native-extras-hint:${account}`;

function seen(account: string): boolean {
  try {
    return localStorage.getItem(key(account)) === "1";
  } catch {
    return true;
  }
}

// Whoever installed the app before reminders were asked for in context, or skipped onboarding,
// still has the permission undecided, and Android 13+ then delivers nothing. While it stays
// undecided, Today offers it with one tap; "Agora não" hides it on this device.
const remindersKey = (account: string) => `eut:native-reminders-ask:${account}`;

function RemindersAsk({ account }: { account: string }) {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(remindersKey(account)) === "1";
    } catch {
      return false;
    }
  });
  const [busy, setBusy] = useState(false);
  if (hidden) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(remindersKey(account), "1");
    } catch {
      /* shown again next time */
    }
    setHidden(true);
  };
  return (
    <aside className={styles.hint} role="note">
      <p className={styles.text}>{t("today.remindersAsk")}</p>
      <div className={styles.actions}>
        <button
          type="button"
          className="eut-btn-solid"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await requestNativeNotificationPermission();
            } finally {
              setBusy(false);
            }
          }}
        >
          {t("today.remindersAllow")}
        </button>
        <button type="button" className={styles.dismiss} onClick={dismiss}>
          {t("today.remindersLater")}
        </button>
      </div>
    </aside>
  );
}

export function NativeExtrasHint() {
  const { permission } = useNativeNotificationState();
  const { data: user } = useAuth();
  if (user && isNativeApp() && permission === "prompt") return <RemindersAsk account={user.id} />;
  return <ExtrasHint />;
}

function ExtrasHint() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: user } = useAuth();
  const [hidden, setHidden] = useState(() => !user || !isNativeApp() || seen(user.id));
  if (hidden || !user) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(key(user.id), "1");
    } catch {
      /* shown again next time */
    }
    setHidden(true);
  };
  return (
    <aside className={styles.hint} role="note">
      <p className={styles.text}>
        {t(Capacitor.getPlatform() === "ios" ? "today.nativeExtrasIos" : "today.nativeExtras")}
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className="eut-btn-outline"
          onClick={() => {
            dismiss();
            void navigate({ to: "/settings", hash: "settings-notifications" });
          }}
        >
          {t("today.nativeExtrasNotices")}
        </button>
        <button type="button" className={styles.dismiss} onClick={dismiss}>
          {t("hint.dismiss")}
        </button>
      </div>
    </aside>
  );
}
