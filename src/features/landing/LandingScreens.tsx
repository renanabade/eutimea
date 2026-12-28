import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "@/components/Sheet";
import { LandingIcon } from "./LandingIcon";

export type LandingFeature = "estudos" | "ritmo" | "calendario";
export type LandingShot = "hoje" | LandingFeature;
type ShotProps = { shot: LandingShot; lng: string; mode: "light" | "dark"; alt: string; priority?: boolean };

// Dimensions follow shared/landingShots.json: Hoje desktop is a 1280×800 viewport at 2×.
export function LandingShotImage({ shot, lng, mode, alt, priority = false }: ShotProps) {
  const base = `/landing/${lng}/${mode}/${shot}`;
  const loading = priority ? "eager" : "lazy";
  return shot === "hoje" ? (
    <picture>
      <source media="(max-width: 700px)" srcSet={`${base}-mobile.webp`} width="780" height="1688" />
      <img
        src={`${base}-desktop.webp`}
        width="2560"
        height="1600"
        alt={alt}
        loading={loading}
        fetchPriority={priority ? "high" : undefined}
        decoding="async"
      />
    </picture>
  ) : (
    <img src={`${base}-mobile.webp`} alt={alt} width="780" height={1688} loading={loading} decoding="async" />
  );
}

export function LandingScreenDialog({ onClose, ...props }: ShotProps & { onClose: () => void }) {
  const { t } = useTranslation();
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);
  const title = t(`lp.feature.${props.shot}.name`);
  return (
    <Sheet label={title} onClose={onClose} className="eut-landing ld-screen">
      <header className="ld-screen-head">
        <h2>{title}</h2>
        <button type="button" className="ld-icon-btn" onClick={onClose} aria-label={t("common.close")}>
          <LandingIcon name="close" />
        </button>
      </header>
      <div className="ld-screen-body">
        <LandingShotImage {...props} />
      </div>
    </Sheet>
  );
}
