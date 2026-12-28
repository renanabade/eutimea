// src/components/SourceEmpty.tsx — empty-state ACOLHEDOR e padrão das fontes (Bloco D · T4).
// Todo vazio: um título acolhedor que diz o que a tela faz e um CTA primário que CRIA a coisa
// certa ali mesmo — nunca um beco sem saída nem um único link que leva pra longe.
// Usado por Estudos, Casa, Treino e Leituras.
// Renderiza dentro da página da fonte (source.css tem os estilos .eut-src-empty*).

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
