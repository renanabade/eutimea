// Nome da cor para leitor de tela (#90 B12). As cores das Áreas e calendários são tokens
// (`--cat-1`…`--cat-7`) cujo tom muda com o tema; o nome sai da cor resolvida agora, não do token.
export type ColorNameKey = "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink" | "gray";

function rgbOf(value: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const h =
      hex[1]!.length === 3
        ? hex[1]!
            .split("")
            .map((c) => c + c)
            .join("")
        : hex[1]!;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(value.trim());
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** Faixa de matiz da cor (hex ou rgb). Pouca saturação vira cinza. */
export function colorNameKey(value: string): ColorNameKey | null {
  const rgb = rgbOf(value);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    delta = max - min;
  const light = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
  if (saturation < 0.12) return "gray";
  let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  hue = (hue * 60 + 360) % 360;
  return hue < 15 || hue >= 345
    ? "red"
    : hue < 40
      ? "orange"
      : hue < 70
        ? "yellow"
        : hue < 160
          ? "green"
          : hue < 195
            ? "teal"
            : hue < 255
              ? "blue"
              : hue < 300
                ? "purple"
                : "pink";
}

/** Resolve `var(--token)` no documento e devolve a chave do nome. */
export function resolvedColorNameKey(color: string): ColorNameKey | null {
  if (typeof document === "undefined") return null;
  const token = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
  const value = token ? getComputedStyle(document.documentElement).getPropertyValue(token) : color;
  return colorNameKey(value);
}

/** "Cor 3, verde": a posição continua e o nome vem da cor do tema atual. */
export function swatchLabel(t: (key: string) => string, color: string, index: number): string {
  const name = resolvedColorNameKey(color);
  return `${t("areas.color")} ${index + 1}${name ? `, ${t(`color.${name}`)}` : ""}`;
}
