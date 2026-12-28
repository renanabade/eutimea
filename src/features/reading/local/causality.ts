import type { ReadingLocalChange } from "../../../../shared/reading/sync";

/** A daily entry also updates the track's progress. Its receipt is a DAILY version,
 * never a TRACK version; a successor must wait for the pull of that side effect. */
export function readingDependsOn(change: ReadingLocalChange, earlier: ReadingLocalChange): boolean {
  if (change.source_id !== earlier.source_id) return false;
  if (change.type.split(".")[0] === earlier.type.split(".")[0] && change.id === earlier.id) return true;
  if (change.type === "track.create" && earlier.type === "item.create" && change.data.item_id === earlier.id)
    return true;
  const trackId =
    change.type === "daily.set" ? change.data.track_id : change.type === "track.update" ? change.id : null;
  if (!trackId) return false;
  return earlier.type === "daily.set"
    ? earlier.data.track_id === trackId
    : (earlier.type === "track.create" || earlier.type === "track.update") && earlier.id === trackId;
}
