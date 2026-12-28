/**
 * Decides whether section navigation still fits on the same line.
 *
 * There is no number of sections that is "too many": four short names may fit and two long sections may not. The
 * decision comes from the rendered width of the chips and the space left after the neighboring actions in the bar.
 */
export function shouldUseSectionPicker({
  narrow,
  tabsWidth,
  controlsWidth,
  extrasWidth,
  gap = 10,
}: {
  narrow: boolean;
  tabsWidth: number;
  controlsWidth: number;
  extrasWidth: number;
  gap?: number;
}): boolean {
  if (narrow) return true;
  if (tabsWidth <= 0 || controlsWidth <= 0) return false;
  return tabsWidth > controlsWidth - extrasWidth - gap;
}
