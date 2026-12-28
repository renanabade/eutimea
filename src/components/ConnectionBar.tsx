// Connection feedback at the top of the app. It only informs: the offline queue and "last write wins" stay as they
// are.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { OfflineAssetsNotice } from "./OfflineAssetsBar";

export function ConnectionBar() {
  const { t } = useTranslation();
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  const [remote, setRemote] = useState(false);
  useEffect(() => {
    const up = () => setOnline(true),
      down = () => setOnline(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const updated = () => {
      setRemote(true);
      clearTimeout(timer);
      timer = setTimeout(() => setRemote(false), 6000);
    };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    window.addEventListener("eut:remote-update", updated);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      window.removeEventListener("eut:remote-update", updated);
    };
  }, []);
  if (!online) return <OfflineAssetsNotice message={t("app.offline")} />;
  if (remote)
    return (
      <OfflineAssetsNotice
        message={t("app.remoteUpdate")}
        action={t("common.close")}
        onAction={() => setRemote(false)}
      />
    );
  return null;
}
