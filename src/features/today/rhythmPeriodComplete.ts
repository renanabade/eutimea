export function rhythmPeriodComplete(
  lines: readonly { source_key: string }[],
  isDone: (sourceKey: string) => boolean,
): boolean {
  return lines.length > 0 && lines.every((line) => isDone(line.source_key));
}
