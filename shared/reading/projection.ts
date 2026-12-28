export type ReadingState = "want_to_read" | "reading" | "paused" | "finished" | "abandoned";
type TrackLike = { id: string; item_id: string; status: ReadingState };

/** Tracks come newest-first from the API/local replica. Prefer an open reread; a finished
 * record is history and must never mask a later reread of the same book. */
export function selectCurrentTrack<T extends TrackLike>(tracks: readonly T[], itemId: string): T | undefined {
  return (
    tracks.find((track) => track.item_id === itemId && track.status !== "finished") ??
    tracks.find((track) => track.item_id === itemId)
  );
}

/** Existing completion/flag rows remain readable until the person starts a new track. */
export function projectReadingState(input: {
  track?: { status: ReadingState };
  legacyDone: boolean;
  legacyHighlighted: boolean;
}): ReadingState {
  if (input.track) return input.track.status;
  if (input.legacyDone) return "finished";
  if (input.legacyHighlighted) return "reading";
  return "want_to_read";
}
