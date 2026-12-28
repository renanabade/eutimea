// src/features/settings/AvatarPicker.tsx — escolha de avatar predefinido em Ajustes → Conta.
import { useRef, useState } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AVATARS, type AvatarId } from "@shared/avatars";
import { useAuth, useUpdateMe } from "@/lib/auth";
import { UserAvatar } from "@/components/UserAvatar";
import { SettingsFeedback } from "./SettingsFeedback";
import styles from "./avatarPicker.module.css";

export function AvatarPicker() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const updateMe = useUpdateMe();
  const [open, setOpen] = useState(false);
  const busy = useIsMutating({ mutationKey: ["account-preferences"] }) > 0;
  const trigger = useRef<HTMLButtonElement>(null);

  const current = user?.avatar ?? null;
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const choose = (next: AvatarId | null) => {
    if (busy || next === current) return;
    updateMe.mutate({ avatar: next });
  };

  return (
    <>
      <div className="eut-settings-row">
        {open ? (
          <div className={styles.panel}>
            <div className={styles.panelHead}>
              <div className={styles.preview}>
                <UserAvatar avatar={current} name={user?.display_name} size="md" />
                <div className="key">
                  <span className="name">{t("settings.avatar")}</span>
                  <span className="hint">{t("settings.avatarHint")}</span>
                </div>
              </div>
              <button type="button" className="eut-btn-outline" onClick={close} disabled={busy}>
                {t("common.done")}
              </button>
            </div>
            <div className={styles.grid} role="radiogroup" aria-label={t("settings.avatar")}>
              <button
                type="button"
                role="radio"
                aria-checked={current === null}
                aria-label={t("avatar.initial")}
                className={styles.option}
                data-selected={current === null ? "1" : undefined}
                disabled={busy}
                onClick={() => choose(null)}
              >
                <UserAvatar avatar={null} name={user?.display_name} size="sm" />
              </button>
              {AVATARS.map((preset) => {
                const selected = current === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={t(`avatar.${preset.id}`)}
                    className={styles.option}
                    data-selected={selected ? "1" : undefined}
                    disabled={busy}
                    onClick={() => choose(preset.id)}
                  >
                    <UserAvatar avatar={preset.id} name={user?.display_name} size="sm" />
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            <div className={styles.summary}>
              <UserAvatar avatar={current} name={user?.display_name} size="md" />
              <div className="key">
                <span className="name">{t("settings.avatar")}</span>
                <span className="hint">{current ? t(`avatar.${current}`) : t("settings.avatarHint")}</span>
              </div>
            </div>
            <button
              ref={trigger}
              type="button"
              className="eut-btn-outline"
              onClick={() => {
                updateMe.reset();
                setOpen(true);
              }}
            >
              {t("settings.editAvatar")}
            </button>
          </>
        )}
      </div>
      <SettingsFeedback state={updateMe} />
    </>
  );
}
