export type NavigationScope = { ownerId: string; baseIndex: number };

const SCOPE_KEY = "eut:navigation-scope";

function readScope(): NavigationScope | null {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(SCOPE_KEY) ?? "null") as Partial<NavigationScope> | null;
    return parsed &&
      typeof parsed.ownerId === "string" &&
      typeof parsed.baseIndex === "number" &&
      Number.isInteger(parsed.baseIndex)
      ? { ownerId: parsed.ownerId, baseIndex: parsed.baseIndex }
      : null;
  } catch {
    return null;
  }
}

export function navigationScopeFor(ownerId: string): NavigationScope | null {
  const scope = readScope();
  return scope?.ownerId === ownerId ? scope : null;
}

export function rememberNavigationScope(ownerId: string, index: number): void {
  if (!ownerId || navigationScopeFor(ownerId)) return;
  try {
    sessionStorage.setItem(SCOPE_KEY, JSON.stringify({ ownerId, baseIndex: index } satisfies NavigationScope));
  } catch {
    /* navigation proceeds with the fallback when sessionStorage is unavailable */
  }
}

export function shouldUseAppHistory(ownerId: string, index: number): boolean {
  const scope = navigationScopeFor(ownerId);
  return !!scope && index > scope.baseIndex;
}

export function sourceBackFallback(categoryIds: string[]): string {
  return categoryIds.length === 1 ? `/areas/${encodeURIComponent(categoryIds[0]!)}` : "/areas";
}

export function areaBackFallback(
  categoryId: string,
  categories: ReadonlyArray<{ id: string; parent_id?: string | null }>,
): string {
  const parentId = categories.find((category) => category.id === categoryId)?.parent_id;
  return parentId ? `/areas/${encodeURIComponent(parentId)}` : "/areas";
}

export function writingBackFallback(folderId: string | null): string {
  return folderId ? `/writing?folder=${encodeURIComponent(folderId)}` : "/writing";
}
