export async function submitTodayTask({
  title,
  sourceId,
  createSource,
  addItem,
  clearDraft,
}: {
  title: string;
  sourceId?: string;
  createSource: () => Promise<{ source: { id: string } }>;
  addItem: (sourceId: string, title: string) => Promise<void>;
  clearDraft: () => void;
}) {
  const targetSourceId = sourceId ?? (await createSource()).source.id;
  await addItem(targetSourceId, title);
  clearDraft();
  return targetSourceId;
}
