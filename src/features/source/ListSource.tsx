// ListSource: apresentação da fonte; operações continuam nos hooks compartilhados.
import type { SourceWithItems } from "@/lib/sources";
import { useTranslation } from "react-i18next";
import { useToday } from "@/lib/useToday";
import { occurrenceKey, isoDate } from "@shared/occurrence";
import { useDoneKeys, useToggleCompletion } from "@/lib/completion";
import { useAddItem, useUpdateItem, useDeleteItem } from "@/lib/sources";
import { useWhoMarked } from "@/lib/whoMarked";
import { sourceKey } from "@shared/keys";
import { EditableItem, QuickAddInline } from "./SourceItemControls";
import styles from "./dailySources.module.css";

export function ListSource({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const today = useToday();
  const occ = occurrenceKey("date", { date: today });
  const scopePrefix = isoDate(today);
  const doneKeys = useDoneKeys(scopePrefix);
  const toggle = useToggleCompletion(scopePrefix);
  const addItem = useAddItem(source.id);
  const updateItem = useUpdateItem(source.id);
  const deleteItem = useDeleteItem(source.id);
  const whoMarked = useWhoMarked(source, scopePrefix);
  const color = source.color ?? "var(--accent)";

  const items = source.items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);
  const isDone = (key: string) => doneKeys.data?.has(key) ?? false;

  return (
    <div className={`src-list ${styles.list}`}>
      {/* T5c: a Lista do dia lembra, num sussurro, que amanhã ela acorda limpa (informação, não gestão) */}
      <p className="src-list-hint">{t("source.listResetHint")}</p>
      {items.length === 0 && <p className="src-empty">{t("source.list.empty")}</p>}
      {items.map((it) => {
        const key = sourceKey(source.id, occ, it.id);
        return (
          <EditableItem
            key={it.id}
            item={it}
            done={isDone(key)}
            color={color}
            by={whoMarked(key)}
            onToggle={() => toggle.mutate({ source_key: key, done: !isDone(key) })}
            onRename={(title) => updateItem.mutateAsync({ itemId: it.id, title })}
            onDelete={() => deleteItem.mutateAsync(it.id)}
          />
        );
      })}
      <QuickAddInline
        placeholder={t("source.addItem")}
        pending={addItem.isPending}
        onAdd={(title) => addItem.mutateAsync({ title, kind: "task" })}
      />
      {(addItem.isError || updateItem.isError || deleteItem.isError || toggle.isError) && (
        <p className={styles.error} role="alert">
          {t("source.changeError", "Não foi possível concluir a alteração. Tente novamente.")}
        </p>
      )}
    </div>
  );
}
