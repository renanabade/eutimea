import { useTranslation } from "react-i18next";
import { BrandMark } from "./BrandMark";
import "./BootMark.css";

// App waiting state (session, screens loaded on demand). The mark and the text are visible immediately: a delay
// left the screen empty after the confirmation code.
export function BootMark() {
  const { t } = useTranslation();
  return (
    <div className="eut-boot" role="status" aria-live="polite" aria-busy="true">
      <BrandMark size={40} className="eut-boot-mark" />
      <p className="eut-boot-label">{t("common.loading")}</p>
    </div>
  );
}
