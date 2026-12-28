// PenGlyph: the Notebook pen, in the same stroke family as SourceIcon (1.6, round caps). It lives here because the
// Notebook link appears in two places: on the area grid card (old per-area link) and in the button inside the
// SOURCE (0020). One drawing, two uses.

export function PenGlyph({ size = 23 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20l3.6-.9L19.2 7.5a2 2 0 0 0-2.7-2.7L4.9 16.4 4 20z" />
      <path d="M13.5 6.5l3 3" />
    </svg>
  );
}
