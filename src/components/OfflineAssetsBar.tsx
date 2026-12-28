import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { getOfflineAssetsState, subscribeOfflineAssets } from "@/lib/offlineAssets";
import "./OfflineAssetsBar.css";

export function OfflineAssetsNotice({
  message,
  action,
  onAction,
}: {
  message: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="eut-updatebar" role="status">
      {message}
      {action && onAction && (
        <button type="button" className="eut-updatebar__action" onClick={onAction}>
          {action}
        </button>
      )}
    </div>
  );
}

export function OfflineAssetsBar() {
  const { t } = useTranslation();
  const assets = useSyncExternalStore(subscribeOfflineAssets, getOfflineAssetsState, getOfflineAssetsState);

  if (!import.meta.env.PROD || assets.status !== "update-ready") return null;
  // Reload only on request: an open form or draft must not disappear under the person.
  return (
    <OfflineAssetsNotice
      message={t("finance.sync.assetsUpdate")}
      action={t("finance.sync.assetsReload")}
      onAction={() => window.location.reload()}
    />
  );
}
