import type { Moment } from "@shared/engines";
import type { UpdateItem } from "@shared/schemas";
import type { SourceItem } from "@shared/types";

export type ActivityDraft = {
  title: string;
  days: number[];
  moment: Moment | "";
  time: string;
  sourceRequest: string;
  itemRequest: string;
  remote?: boolean;
};
export type ActivityReceipt = { item: SourceItem };
export type ActivityUpdate = UpdateItem & { itemId: string; targetSourceId: string; remote?: boolean };

/** A repeated create returns its original item. Reconcile later edits on that same item. */
export async function saveRhythmActivity({
  draft,
  checkpoint,
  add,
  update,
  onConfirmed,
  reset,
}: {
  draft: ActivityDraft;
  checkpoint: () => Promise<void>;
  add: (draft: ActivityDraft) => Promise<ActivityReceipt>;
  update: (value: ActivityUpdate) => Promise<ActivityReceipt>;
  onConfirmed?: (receipt: ActivityReceipt) => void;
  reset: () => Promise<void>;
}): Promise<ActivityReceipt & { draftCleared: boolean }> {
  await checkpoint();
  const title = draft.title.trim();
  let receipt = await add({ ...draft, title });
  const { item } = receipt;
  const days = item.payload.dow;
  const matches =
    item.title === title &&
    Array.isArray(days) &&
    days.length === draft.days.length &&
    draft.days.every((day) => days.includes(day)) &&
    (item.payload.moment ?? "") === draft.moment &&
    (item.payload.time ?? "") === draft.time;
  if (!matches) {
    const payload: SourceItem["payload"] = { ...item.payload, dow: draft.days };
    if (draft.moment) payload.moment = draft.moment;
    else delete payload.moment;
    if (draft.time) payload.time = draft.time;
    else delete payload.time;
    receipt = await update({
      targetSourceId: item.source_id,
      itemId: item.id,
      title,
      payload,
      remote: draft.remote,
    });
  }
  // Persist navigation/receipt metadata before cleanup removes the draft's retry identity.
  onConfirmed?.(receipt);
  // The domain write is already confirmed. A storage cleanup failure must not report it as failed.
  try {
    await reset();
    return { ...receipt, draftCleared: true };
  } catch {
    return { ...receipt, draftCleared: false };
  }
}
