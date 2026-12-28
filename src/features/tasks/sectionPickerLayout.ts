/**
 * Decide se a navegação por seções ainda cabe na mesma linha.
 *
 * Não existe um número de seções "demais": quatro nomes curtos podem caber e duas
 * seções longas podem não caber. A decisão vem da largura renderizada dos chips e do
 * espaço que sobra depois das ações vizinhas da barra.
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
