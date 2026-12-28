// SharedItemAssignees: apresentação da fonte; operações continuam nos hooks compartilhados.
import type { SourceWithItems } from "@/lib/sources";
import { useTranslation } from "react-i18next";
import { useMembers } from "@/lib/share";
import { useUpdateItem } from "@/lib/sources";
import { Select } from "@/components/Select";

export function SharedItemAssignees({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const members = useMembers(source.id, !!source.shared_role, source.type);
  const updateItem = useUpdateItem(source.id);
  const items = source.items.filter((item) => !item.hidden);
  if (!source.shared_role || source.type === "tasks" || source.type === "calendar" || items.length === 0) return null;
  const options = [
    { value: "", label: t("share.assignee.none") },
    ...(members.data ?? []).map((member) => ({ value: member.user_id, label: member.name || t("share.someone") })),
  ];

  return (
    <details className="src-assignees">
      <summary>{t("share.assignee.manage")}</summary>
      <p>{t("share.assignee.hint")}</p>
      <div className="src-assignee-list">
        {items.map((item) => (
          <div className="src-assignee-row" key={item.id}>
            <span>{item.title || t("share.assignee.untitled")}</span>
            <Select
              value={item.assignee_id ?? ""}
              options={options}
              ariaLabel={`${t("share.assignee.label")} ${item.title}`}
              onChange={(assignee_id) => updateItem.mutate({ itemId: item.id, assignee_id: assignee_id || null })}
            />
          </div>
        ))}
      </div>
    </details>
  );
}
