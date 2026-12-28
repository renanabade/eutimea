import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { FirstActionChoices } from "@/features/onboarding/FirstActionEntry";
import { useAccountHint } from "@/lib/accountHints";
import type { DiscoveryStart } from "@/features/discovery/catalog";

/** A conta ainda não tem NADA dentro: nenhuma pasta criada e nenhuma fonte com item.
 *
 *  É o que separa quem acabou de chegar — cujas únicas fontes nasceram de abrir uma aba — de quem
 *  já começou. Fonte que EXISTE não conta; fonte com conteúdo conta. Eventos de agenda ficam de
 *  fora porque não viajam em `items` (medido), então a única imprecisão possível é convidar quem
 *  só marcou um compromisso a criar a primeira pasta — convite que segue verdadeiro, já que pasta
 *  ela não tem.
 *
 *  Função pura de propósito: é ela que a sentinela trava (tests/primeiroCaminho.test.ts). */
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
  // Dispensar não é um beco: fica a proposta numa frase e o caminho para o primeiro hábito.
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
