// src/features/today/TodayCardMenu.tsx: the "⋯" of a Today card: open, rename, pin, take off Today and delete, all
// without leaving the screen. The Calendar, the board and NOW hold more than what the card shows, so here they only
// open, pin and leave Today; deleting them happens inside or in Cards.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ObjectMenu } from "@/components/ObjectMenu";
import { DeleteSource } from "@/features/source/DeleteSource";
import { useSetSourceToday, useUpdateSource, type SourceWithItems } from "@/lib/sources";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { useTodayPins } from "@/lib/todayPins";

const WHOLE_TOOL = ["calendar", "tasks", "picker"];

export function TodayCardMenu({ source, name, fixed }: { source: SourceWithItems; name?: string; fixed?: boolean }) {
  const { t } = useTranslation();
  const setToday = useSetSourceToday();
  const update = useUpdateSource();
  const pins = useTodayPins();
  const title = name || displaySourceTitle(source, t);
  const own = source.shared_role !== "member" && !WHOLE_TOOL.includes(source.type);
  const door =
    source.type === "calendar" ? (
      <Link to="/calendar" className="eut-omenu-item" role="menuitem">
        {t("card.open")}
      </Link>
    ) : source.type === "picker" ? (
      <Link to="/now" className="eut-omenu-item" role="menuitem">
        {t("card.open")}
      </Link>
    ) : (
      <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-omenu-item" role="menuitem">
        {t("card.open")}
      </Link>
    );
  return (
    <ObjectMenu
      ariaLabel={`${t("areas.options")} · ${title}`}
      renameValue={own ? title : undefined}
      onRename={own ? (next) => update.mutate({ id: source.id, title: next }) : undefined}
    >
      {(close) => (
        <>
          {door}
          {!fixed && (
            <button
              type="button"
              className="eut-omenu-item"
              role="menuitem"
              onClick={() => {
                pins.toggle(source.id);
                close();
              }}
            >
              {t(pins.isPinned(source.id) ? "card.unpin" : "source.pinOffHint")}
            </button>
          )}
          <button
            type="button"
            className="eut-omenu-item"
            role="menuitem"
            disabled={setToday.isPending}
            onClick={() => {
              setToday.mutate({ id: source.id, show: false });
              close();
            }}
          >
            {t("card.hide")}
          </button>
          {own && <DeleteSource source={source} onDeleted={close} />}
        </>
      )}
    </ObjectMenu>
  );
}
