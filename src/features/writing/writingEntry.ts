const WRITING_HOME_EVENT = "eut:writing-home";

export function shouldResumeWritingPage({
  narrow,
  folder,
  page,
}: {
  narrow: boolean;
  folder: string | null;
  page: string | null;
}): boolean {
  return !narrow && !folder && !page;
}

export function shouldSeedWritingPage({
  narrow,
  loading,
  pageCount,
  selectedId,
  folder = null,
  pending,
}: {
  narrow: boolean;
  loading: boolean;
  pageCount: number;
  selectedId: string | null;
  /** A `?folder=` door: the person came for that folder, which may still be on its way to this device. */
  folder?: string | null;
  pending: boolean;
}): boolean {
  return !folder && !narrow && !loading && pageCount === 0 && !selectedId && !pending;
}

export function notifyWritingHome(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WRITING_HOME_EVENT));
}

export function subscribeWritingHome(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(WRITING_HOME_EVENT, listener);
  return () => window.removeEventListener(WRITING_HOME_EVENT, listener);
}
