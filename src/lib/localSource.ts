/**
 * Asks the replica whether the source is its own. A replica that did not open (IndexedDB unavailable, unreadable
 * key) throws an error instead of answering; in that case the source is treated as not local and writing proceeds
 * through the API, as when there is no replica. Without this, a broken replica brought down writes of sources that
 * are not even its own, because callers query several replicas in sequence.
 */
export async function ownsSource(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check();
  } catch {
    return false;
  }
}
