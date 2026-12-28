// src/components/SourceEmpty.tsx: WELCOMING, default empty state of sources. Every empty one: a welcoming title
// saying what the screen does and a primary CTA that CREATES the right thing right there, never a dead end or a
// single link that takes you far away. Used by Studies, Home, Workout and Reading. Renders inside the source page
// (source.css has the .eut-src-empty* styles).

import "./SourceEmpty.css";

export function SourceEmpty({
  title,
  ctaLabel,
  onCta,
  ctaPending,
  children,
}: {
  title: string;
  ctaLabel?: string;
  onCta?: () => void;
  ctaPending?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="eut-src-empty">
      <h2 className="eut-src-empty-title">{title}</h2>
      {ctaLabel && onCta && (
        <button type="button" className="eut-src-empty-cta" disabled={ctaPending} onClick={onCta}>
          {ctaLabel}
        </button>
      )}
      {children}
    </div>
  );
}
