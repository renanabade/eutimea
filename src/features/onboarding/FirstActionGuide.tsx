import { useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import {
  dismissFirstAction,
  firstActionSnapshot,
  readFirstAction,
  subscribeFirstAction,
  type FirstActionKind,
} from "@/lib/firstAction";
import "@/components/FirstVisitHint.css";
import styles from "./firstAction.module.css";

export function useFirstAction() {
  const { data: user } = useAuth();
  useSyncExternalStore(subscribeFirstAction, () => firstActionSnapshot(user?.id ?? ""));
  return user ? readFirstAction(user.id) : null;
}
export function FirstActionGuide({ kind, savedContent }: { kind: FirstActionKind; savedContent?: ReactNode }) {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const action = useFirstAction();
  if (!user || action?.kind !== kind || action.dismissed) return null;
  return (
    <aside className={`eut-hint ${styles.guide}`} aria-label={t("first.help")}>
      <div className={styles.guideCopy}>
        <p className="eut-hint-text" role="status">
          {t(`first.${action.createdOn ? "saved" : "hint"}.${kind}`)}
        </p>
        {action.createdOn && savedContent}
      </div>
      <button className="eut-hint-dismiss" type="button" onClick={() => dismissFirstAction(user.id)}>
        {t("first.dismiss")}
      </button>
    </aside>
  );
}
