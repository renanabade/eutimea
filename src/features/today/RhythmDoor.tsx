import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { useAccountHint } from "@/lib/accountHints";

/** The Rhythm is optional: the invitation stays until the person creates a practice or hides it. */
export function RhythmDoor() {
  const { t } = useTranslation();
  const hint = useAccountHint("today-rhythm");
  if (hint.seen) return null;
  return (
    <div className="eut-today-start-door">
      <Link to="/rhythm" className="eut-today-start-cta">
        {t("first.choice.rhythm")}
      </Link>
      <button type="button" className="eut-today-start-hide" onClick={hint.dismiss}>
        {t("first.hide")}
      </button>
    </div>
  );
}
