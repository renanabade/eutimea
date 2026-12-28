import { useTranslation } from "react-i18next";
import { BrandMark } from "./BrandMark";
import "./BootMark.css";

// Espera do app (sessão, telas carregadas sob demanda). A marca e o texto ficam visíveis na hora:
// um atraso deixava a tela vazia depois do código de confirmação.
export function BootMark() {
  const { t } = useTranslation();
  return (
    <div className="eut-boot" role="status" aria-live="polite" aria-busy="true">
      <BrandMark size={40} className="eut-boot-mark" />
      <p className="eut-boot-label">{t("common.loading")}</p>
    </div>
  );
}
