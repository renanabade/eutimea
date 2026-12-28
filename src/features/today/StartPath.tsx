import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { FirstActionChoices } from "@/features/onboarding/FirstActionEntry";
import { useAccountHint } from "@/lib/accountHints";
import type { DiscoveryStart } from "@/features/discovery/catalog";

/**
 * The account has NOTHING inside yet: no folder created and no source with items.
 *
 *  It is what separates who has just arrived (whose only sources were born from opening a tab) from who has already
 *  started. A source that EXISTS does not count; a source with content counts. Calendar events are left out because
 *  they do not travel in `items` (measured), so the only possible inaccuracy is inviting someone who only scheduled
 *  an appointment to create the first folder: an invitation that is still true, since they have no folder.
 *
 *  A pure function on purpose: it is what the sentinel locks (tests/primeiroCaminho.test.ts).
 */
export function contaSemNada(
  sources: ReadonlyArray<{ items?: ReadonlyArray<unknown> }>,
  categories: ReadonlyArray<unknown>,
): boolean {
  return categories.length === 0 && sources.every((s) => (s.items?.length ?? 0) === 0);
}

export function StartPath() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const hint = useAccountHint("today-start");
  // Dismissing is not a dead end: the proposal stays in one sentence with the path to the first habit.
  if (hint.seen)
    return (
      <div className="eut-today-start-door">
        <p className="eut-today-start-again">{t("today.startAgain")}</p>
        <Link to="/rhythm" className="eut-today-start-cta">
          {t("first.choice.rhythm")}
        </Link>
      </div>
    );
  const start = (value: DiscoveryStart) => {
    if (value.kind === "source") {
      void navigate({ to: "/source/$sourceId", params: { sourceId: value.sourceId } });
      return;
    }
    if (value.kind === "gallery") {
      try {
        sessionStorage.setItem("eut:areas:start-gallery", value.galleryId);
      } catch {
        /* navigation still works */
      }
      void navigate({ to: "/areas" });
      return;
    }
    if (value.intent)
      try {
        sessionStorage.setItem("eut:calendar:start-intent", value.intent);
      } catch {
        /* optional shortcut */
      }
    void navigate({ to: value.to });
  };
  return <FirstActionChoices onStart={start} onDismiss={hint.dismiss} />;
}
