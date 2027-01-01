import { MuteToggle } from "@/components/MuteToggle";
import { muteKey } from "@shared/notificationMutes";
import { isNativeApp } from "@/lib/native";
import { useFirstAction } from "@/features/onboarding/FirstActionGuide";
import { useActionDraft } from "@/features/onboarding/useActionDraft";
// src/features/tasks/TasksBoard.tsx: Tasks (`tasks` type). Narrow column in the Things style.
//
// Structural audit (2026-07-29): three fundamental changes, not pixel ones:
//
// 1. The task got a WHEN (`payload.date`, optional). The product's north star is Things 3, which is organized by
//    time; here there were only sections and "tone", and Today was forced to dump the whole board (with a cap of 6
//    hiding the rest). Marking a day is the gesture that TAKES next week's things out of today. It is not a
//    deadline: no date is still normal, and a past date does not become "overdue": it shows today, with the day
//    said quietly.
// 2. "Sort by urgency" DIED. It took the `tom`, a descriptive vocabulary (tranquilo, leve, foco, urgente, livre),
//    and turned it into a 0 to 4 scale, with "livre" tying with "no tone" at the bottom of the list. That is
//    ranking a person's work by a mood: a disguised scoreboard, the thing the product promises not to do. In its
//    place came a LENS that regroups without ranking (by section · by date): an axis, not a podium.
// 3. REAL manual reordering (row ⋯ → move ↑/↓). Before, "manual" was just frozen creation order: there was no way
//    to pull what matters to the top, the central gesture of Things. By menu (not only drag): works with keyboard,
//    screen reader and touch.
//
// Per-object management in the "⋯" (Edit mode is dead across the whole app). Create and edit use the SAME component
// (TaskComposer) on different surfaces: create is the row at the foot of the list, edit is the sheet: see
// ./composer.ts. NO data moves: completion = source_key (CONTRACTS §1–2); state in payload {section, tone, note,
// date, state}; sections in source.config.sections[].
//
// 0025 (docs/ENCRYPTION.md): a section became {id,label}, the same model as shelves/disciplines (Books/Studies).
// `id` is what travels in `payload.section` and in the `section_links` keys (structural reference, never text);
// `label` is what the person typed: the server encrypts the label, the client only sees the already resolved pair
// (it neither knows nor needs to know about the encryption).

import { Select } from "@/components/Select";
import { LocalDateInput } from "@/components/LocalDateInput";
import { Sheet } from "@/components/Sheet";
import { ObjectMenu } from "@/components/ObjectMenu";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { sourceKey } from "@shared/keys";
import type { SourceItem } from "@shared/types";
import { useAddItem, useUpdateItem, useDeleteItem, useUpdateSource, type SourceWithItems } from "@/lib/sources";
import { useDoneKeys, useToggleCompletion } from "@/lib/completion";
import { usePersistedChoice } from "@/lib/usePersisted";
import { useCategories } from "@/lib/categories";
import { useToday } from "@/lib/useToday";
import { isoDay, dateFromIso } from "@/lib/dates";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { taskDate, taskDeadline, taskTime, shiftIso, whenKind, compareWhen, groupByWhen, movePositions } from "./when";
import { useModalA11y } from "@/lib/useModalA11y";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useMembers } from "@/lib/share";
import { newClientSectionId, type TaskSection } from "./sectionId";
import { PRINCIPAL_TASK_SECTION_ID, taskSectionId, withPrincipalTaskSection } from "./principalSection";
import {
  composerReducer,
  closedState,
  EMPTY_DRAFT,
  recurrenceFromDraft,
  needsSwitchConfirmation,
  type Draft,
  type SwitchTarget,
  type TaskFilter,
} from "./composer";
import { pickOpenTaskItem, resolveOpenTaskItem } from "./sectionDraw";
import { shouldUseSectionPicker } from "./sectionPickerLayout";
import {
  makeSubtask,
  resetSubtasks,
  shouldWarnBeforeCompletion,
  taskPriority,
  taskSubtasks,
  updateSubtask,
  type TaskPriority,
  type TaskSubtask,
} from "./details";
import { useTaskConnection } from "@/lib/tasks";
import { TaskSyncStatus } from "./TaskRecovery";
import { SectionCreateForm } from "./SectionCreateForm";
import {
  nextTaskOccurrence,
  taskCompletionKey,
  taskRecurrence,
  type TaskRecurrenceFrequency,
} from "@shared/taskRecurrence";
import { askForRemindersAfterTimedSave } from "@/lib/nativeNotificationsBridge";
import type { AddItem } from "@shared/schemas";
import { useRapidCreate } from "./rapidCreate";
import { SwipeRow } from "@/components/SwipeRow";
import { formatDayMonth, type TemporalPreferences } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";
import tabs from "@/components/tabs.module.css";
import styles from "./tasks.module.css";

/** Aligned with `addItemSchema.title` in shared/schemas.ts. */
const TASK_TITLE_MAX = 280;

const TONES = ["tranquilo", "leve", "foco", "urgente", "livre"] as const; /* v4 R4c: the free tone comes in */
type Tone = (typeof TONES)[number];
type TaskCreateJob = { title: string; time: string; input: AddItem };
type Filter = TaskFilter;
/** Reading lens: along which axis the board is grouped. None of them sorts by importance. */
type Lens = "section" | "when";
const LENSES: readonly Lens[] = ["section", "when"];

function stateOf(it: SourceItem): string {
  const s = it.payload.state;
  return typeof s === "string" ? s : "active";
}
function strOf(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function TasksBoard({ source }: { source: SourceWithItems }) {
  const { t, i18n } = useTranslation();
  const { runtime: taskRuntime, state: taskConnection } = useTaskConnection();
  const { data: doneKeys } = useDoneKeys("");
  const toggle = useToggleCompletion("");
  const addItem = useAddItem(source.id);
  const persistCreateRef = useRef<(job: TaskCreateJob) => Promise<void>>(async () => {});
  persistCreateRef.current = async (job) => {
    await addItem.mutateAsync(job.input);
    if (job.time) askForRemindersAfterTimedSave();
  };
  const creates = useRapidCreate<TaskCreateJob>((job) => persistCreateRef.current(job));
  const updateItem = useUpdateItem(source.id);
  const deleteItem = useDeleteItem(source.id);
  const updateSource = useUpdateSource();
  const members = useMembers(source.id, !!source.shared_role, source.type);
  // REACTIVE today (rolls over on its own at midnight): the row's "today/tomorrow" never goes stale in an open tab
  const todayIso = isoDay(useToday());

  // Every board has a home section. In old boards it is virtual until the next configuration write; tasks with no
  // section or pointing to a removed section also fall into it.
  const sections = useMemo(() => {
    const configured: TaskSection[] = Array.isArray(source.config.sections)
      ? (source.config.sections as unknown[]).filter(
          (s): s is TaskSection => !!s && typeof s === "object" && typeof (s as TaskSection).id === "string",
        )
      : [];
    return withPrincipalTaskSection(configured, t("tasks.principalSection"));
  }, [source.config.sections, i18n.language, t]);
  const sectionIds = useMemo(() => sections.map((s) => s.id), [sections]);
  const resolvedSectionOf = (item: SourceItem) => taskSectionId(item.payload.section, sectionIds);
  const assigneeOptions = (members.data ?? []).map((member) => ({
    value: member.user_id,
    label: member.name || t("share.someone"),
  }));
  const assigneeNames = new Map(assigneeOptions.map((option) => [option.value, option.label]));

  // N17: a section can be LINKED to an Area (life area). The link lives in source.config.section_links[<section
  // id>] = <category_id> (additive, no column; 0025: keyed by ID, it used to be by name). The section header shows
  // the dot in the area color + its name. An orphan link (deleted area) resolves to nothing: the section stays,
  // without a label ("calm cascade").
  const sectionLinks = (
    source.config.section_links && typeof source.config.section_links === "object" ? source.config.section_links : {}
  ) as Record<string, string>;
  const categoriesQuery = useCategories();
  const catById = new Map((categoriesQuery.data ?? []).map((c) => [c.id, c] as const));
  const linkedAreaForSection = (sectionId: string): { name: string; color: string } | null => {
    const catId = sectionLinks[sectionId];
    if (!catId) return null;
    const cat = catById.get(catId);
    return cat ? { name: cat.name, color: cat.color ?? "var(--accent)" } : null;
  };

  const [filter, setFilter] = useState<Filter>("open");
  // Bulk actions: selection mode in Open; tapping the row checks, the bottom bar acts.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (filter !== "open") {
      setSelecting(false);
      setSelected(new Set());
    }
  }, [filter]);
  // The lens persists PER ACCOUNT (localStorage, same pact as useLearned): leave and come back, the board opens the
  // way you left it. New key (`tasks_lens`): the old one stored "urgency", which no longer exists; the allowlist
  // discards the old value by itself, with no migration.
  const [lens, setLens] = usePersistedChoice<Lens>("tasks_lens", "section", LENSES);
  // N26 (handoff proposal B, 2026-07): HORIZONTAL section selector: filters the list by section. "" is "All"
  // (section names are never empty: addSection requires trim()). Persists PER ACCOUNT; the allowlist is the CURRENT
  // section list at read time (protects against junk from an already deleted section).
  const [sectionFilter, setSectionFilter] = usePersistedChoice<string>("tasks_section_filter", "", ["", ...sectionIds]);
  // CREATE and EDIT stopped being the same state (direction A, 2026-08-17). Creating is a row that opens at the
  // FOOT OF THE LIST, with the live board above: never a sheet over what you came to see. Editing stays in the
  // sheet: then the list has done its job and the object is what is under discussion. The what-stays-open rule
  // lives in ./composer.ts, pure and tested: the impossible state that caused the 08-17 bug can no longer be
  // expressed (see the header there).
  const [ui, dispatch] = useReducer(composerReducer, undefined, closedState);
  const { composing, composeGroup, editingId, draft, switchTarget } = ui;
  const switchConsumed = useRef(false);
  const firstAction = useFirstAction();
  const firstDraft = useActionDraft(`task-${source.id}`, () => ({ ...EMPTY_DRAFT }));
  const openedFirst = useRef(false);
  useEffect(() => {
    if (openedFirst.current || !firstDraft.ready || firstAction?.kind !== "task" || firstAction.createdOn) return;
    openedFirst.current = true;
    dispatch({ type: "compose", section: firstDraft.draft.section || PRINCIPAL_TASK_SECTION_ID });
    if (firstDraft.draft.title) dispatch({ type: "draft", draft: firstDraft.draft });
  }, [firstDraft.ready, firstAction?.kind, firstAction?.createdOn]);
  const setDraft = (next: Draft) => {
    dispatch({ type: "draft", draft: next });
    if (!editingId && firstAction?.kind === "task" && !firstAction.createdOn) firstDraft.setDraft(next);
  };
  const [addingSection, setAddingSection] = useState(false);
  const [sectionName, setSectionName] = useState("");
  const [sectionPending, setSectionPending] = useState(false);
  const [sectionError, setSectionError] = useState<string | null>(null);
  const [drawOpen, setDrawOpen] = useState(false);
  // null is "All" in the Picker. It does not reuse the list filter once open: the frame makes explicit where the
  // choice comes from, instead of hiding a rule in an existing state.
  const [drawScope, setDrawScope] = useState<string | null>(null);
  const [drawnItemId, setDrawnItemId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false); // inline confirmation for the trash (no browser confirm())
  const [moreOpen, setMoreOpen] = useState(false);
  const editInFlight = useRef(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [completionWarningId, setCompletionWarningId] = useState<string | null>(null);
  // 40rem = the same cutoff as the phone block in tasks.module.css. On the rest of the screen, we do not count
  // sections: we measure the chips against the space actually free in the bar.
  const narrow = useMediaQuery("(max-width: 40rem)");
  const sectionControlsRef = useRef<HTMLDivElement>(null);
  const sectionTabsRef = useRef<HTMLSpanElement>(null);
  const sectionExtrasRef = useRef<HTMLDivElement>(null);
  const sectionTabsWidthRef = useRef(0);
  const [useSectionPicker, setUseSectionPicker] = useState(narrow);
  const [resizeTick, setResizeTick] = useState(0);
  // The bar may mount later than the board: when it does, it is measured like on the first render.
  const [controlsShown, setControlsShown] = useState(false);
  const sectionSignature = sections.map((section) => `${section.id}:${section.label}`).join("|");

  // When sections change, renders the row once to update its natural width before deciding whether it fits. On
  // resize, the already measured width is enough and the picker can go back to chips.
  useLayoutEffect(() => {
    sectionTabsWidthRef.current = 0;
    setUseSectionPicker(narrow);
  }, [narrow, sectionSignature]);

  useLayoutEffect(() => {
    const controls = sectionControlsRef.current;
    if (!controls) return;

    const update = () => {
      // In the picker, the extra controls are smaller because "+ section" lives inside the menu. We do not
      // re-evaluate there, or the bar would alternate endlessly between the two forms. When the window is resized,
      // we mount the row again and measure again with all controls present.
      if (!sectionTabsRef.current) return;
      sectionTabsWidthRef.current = sectionTabsRef.current.scrollWidth;
      setUseSectionPicker(
        shouldUseSectionPicker({
          narrow,
          tabsWidth: sectionTabsWidthRef.current,
          controlsWidth: controls.clientWidth,
          extrasWidth: sectionExtrasRef.current?.offsetWidth ?? 0,
        }),
      );
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(controls);
    if (sectionExtrasRef.current) observer.observe(sectionExtrasRef.current);
    // Goes back to the row and MEASURES again on the next layout (resizeTick). Without the new measure, a resize
    // that did not change the bar width (the phone keyboard opening) left the chips spread out even when they did
    // not fit.
    const recheckAfterViewportResize = () => {
      if (!narrow) {
        setUseSectionPicker(false);
        setResizeTick((tick) => tick + 1);
      }
    };
    window.addEventListener("resize", recheckAfterViewportResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", recheckAfterViewportResize);
    };
  }, [narrow, sectionSignature, sectionFilter, addingSection, resizeTick, controlsShown]);

  // section deleted WHILE filtered on it: go back to "All". The usePersistedChoice allowlist only validates on the
  // 1st read (mount): this covers removal within the same session.
  useEffect(() => {
    if (sectionFilter && !sectionIds.includes(sectionFilter)) setSectionFilter("");
  }, [sectionFilter, sectionIds]);

  const occurrenceDateOf = (item: SourceItem) => {
    if (!taskRecurrence(item.payload)) return taskDate(item.payload);
    // In Done, shows the last completed occurrence (otherwise the series always "advances" and the done task
    // disappears from the list / looks reopened on edit).
    if (filter === "done") {
      let occurrence = nextTaskOccurrence(item.payload, taskDate(item.payload) || todayIso);
      let lastDone = "";
      for (let guard = 0; occurrence && occurrence <= todayIso && guard < 10_000; guard++) {
        if (doneKeys?.has(taskCompletionKey(source.id, item.id, item.payload, occurrence))) lastDone = occurrence;
        occurrence = nextTaskOccurrence(item.payload, shiftIso(occurrence, 1));
      }
      return lastDone;
    }
    let occurrence = nextTaskOccurrence(item.payload, todayIso);
    // A completed occurrence advances the series; the previous check remains in history. The limit is only a
    // defense against a corrupted payload, never a retention window.
    for (
      let guard = 0;
      occurrence && doneKeys?.has(taskCompletionKey(source.id, item.id, item.payload, occurrence)) && guard < 10_000;
      guard++
    ) {
      occurrence = nextTaskOccurrence(item.payload, shiftIso(occurrence, 1));
    }
    return occurrence;
  };
  const keyOf = (id: string) => {
    const item = source.items.find((candidate) => candidate.id === id);
    if (!item) return sourceKey(source.id, id, id);
    return taskCompletionKey(source.id, id, item.payload, occurrenceDateOf(item));
  };
  const isDone = (id: string) => doneKeys?.has(keyOf(id)) ?? false;
  const isActiveView = filter === "open" || filter === "done";

  const items = useMemo(
    () => source.items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position),
    [source.items],
  );

  // There is NO effect tying "empty board" to `editing`. There was one, and it was the 2026-08-17 bug: the empty
  // board renders the composer on its own, but the effect also set `editing` to "new" so that its Save would fall
  // into the create branch. On saving the FIRST task, the effect reopened "new" in the gap between saving and the
  // item arriving from the server; when the item arrived, the board mounted WITH the entry sheet open and empty
  // over it (user report: the modal would not close and tasks did not show). Now the empty composer writes through
  // `createTask`, directly, and `editing` belongs only to the sheet: whoever never opened the sheet never sees it.

  // slice according to the filter (Open/Done/Archive/Trash)
  const visible = useMemo(() => {
    if (filter === "archived") return items.filter((it) => stateOf(it) === "archived");
    if (filter === "trash") return items.filter((it) => stateOf(it) === "trashed");
    return items.filter((it) => {
      if (stateOf(it) !== "active") return false;
      const done = isDone(it.id);
      return filter === "open" ? !done : done;
    });
  }, [items, filter, doneKeys]);

  // N26: section filter: only exists in active views (the bar lives next to the Open/Done toggle; Archive/Trash
  // have no bar, so they do not filter). Applies BEFORE grouping: section and date are alternative axes, never
  // simultaneous.
  const bySection = useMemo(() => {
    if (!isActiveView || !sectionFilter) return visible;
    return visible.filter((it) => resolvedSectionOf(it) === sectionFilter);
  }, [visible, isActiveView, sectionFilter, sectionIds]);

  // the same section filter disappears from the "archive done" footer: archive only what is in front of you, never
  // a bigger number hiding tasks from ANOTHER section the person is not even looking at now.
  const doneActiveCount = items.filter(
    (it) => stateOf(it) === "active" && isDone(it.id) && (!sectionFilter || resolvedSectionOf(it) === sectionFilter),
  ).length;

  const whenLens = isActiveView && lens === "when";
  // rows with "when" already read: the order/group logic lives in ./when.ts (pure, tested)
  const whenRows = useMemo(
    () =>
      bySection.map((it) => ({
        it,
        position: it.position,
        date: occurrenceDateOf(it),
        later: it.payload.later === true,
      })),
    [bySection, todayIso, doneKeys],
  );

  // order: by lens. "by section" = MANUAL ORDER (position, which the row ⋯ really changes); "by date" = ascending
  // date, undated last keeping manual order among themselves.
  const ordered = useMemo(() => {
    if (!whenLens) return bySection;
    return [...whenRows].sort(compareWhen).map((r) => r.it);
  }, [whenLens, bySection, whenRows]);

  // 0025: payload.section holds the ID: the ROW needs the label to display (the id never appears on screen). Single
  // map, reused by grouping by section just below.
  const sectionLabelById = useMemo(() => new Map(sections.map((s) => [s.id, s.label] as const)), [sections]);

  const hasSections = sections.length > 0;
  const selectedSection = sectionFilter ? (sections.find((section) => section.id === sectionFilter) ?? null) : null;
  // How many LIVE tasks the section holds: the number the confirmation shows before destroying. Already in the
  // trash does not count: moving to the trash what is already there is not a choice.
  const sectionCount = selectedSection
    ? items.filter((it) => resolvedSectionOf(it) === selectedSection.id && stateOf(it) !== "trashed").length
    : 0;
  const drawItems = useMemo(
    () =>
      items.map((item) => ({
        ...item,
        payload: { ...item.payload, section: resolvedSectionOf(item) },
      })),
    [items, sectionIds],
  );
  const canDrawScope = pickOpenTaskItem(drawItems, drawScope, isDone, () => 0) !== null;
  const currentDrawnItem = resolveOpenTaskItem(drawItems, drawnItemId, drawScope, isDone);
  // with a section filtered, every item already belongs to it: grouping by section would become a single group
  // repeating the name already selected in the bar (redundant header); shows a flat list.
  const sectionGrouped = isActiveView && !whenLens && hasSections;
  const groups = useMemo(() => {
    if (whenLens) {
      const gs = groupByWhen(whenRows, todayIso);
      // a single group = header repeating the obvious (whole board without dates, e.g.) → flat list
      if (gs.length <= 1) return null;
      return gs.map((g) => ({
        key: `when-${g.key}`,
        label: t(`tasks.whenGroup.${g.key}`),
        items: g.items.map((r) => r.it),
        deletable: false,
      }));
    }
    if (sectionGrouped) {
      const buckets = new Map<string, SourceItem[]>();
      for (const it of ordered) {
        const key = resolvedSectionOf(it);
        const arr = buckets.get(key);
        if (arr) arr.push(it);
        else buckets.set(key, [it]);
      }
      // EMPTY section appears in "Open" (direction A): whoever creates the structure before writing needs to see
      // the structure they created, otherwise the new section vanishes the moment it is born and the gesture leaves
      // no trace. In the other views (Done/Archive/Trash) it is not included: there an empty header would say
      // nothing, only pile noise over what the person went to check.
      const keepEmpty = filter === "open";
      const visibleGroups = sectionFilter ? [sectionFilter] : sectionIds;
      return visibleGroups
        .filter((id) => (buckets.get(id)?.length ?? 0) > 0 || keepEmpty)
        .map((id) => ({
          key: id,
          label: sectionLabelById.get(id) ?? "",
          items: buckets.get(id) ?? [],
          deletable: id !== PRINCIPAL_TASK_SECTION_ID,
        }));
    }
    return null;
  }, [whenLens, whenRows, todayIso, sectionGrouped, ordered, sectionIds, sectionLabelById, filter, t]);

  // truly empty list (after section filter + grouping): without this, filtering to a section with no tasks in the
  // current view left the area blank (visible.length still > 0). With a GROUP on screen the general sentence does
  // not come: each empty section already says it is empty, and the two together ("No open task." above "Nothing in
  // this section yet.") said the same thing twice.
  const isEmpty = groups ? groups.length === 0 : ordered.length === 0;
  // very first arrival (there never was a task): the sentence is different: "nothing here yet" speaks of the board;
  // "no open task" speaks of a slice, and on a zeroed board sounds like a filter.
  const neverUsed = items.length === 0;
  // Filters, sections and views appear when there is something to filter: with a task or two, the list is enough.
  const showControls =
    !isActiveView ||
    filter !== "open" ||
    sections.length > 1 ||
    addingSection ||
    visible.length > 2 ||
    items.some((it) => stateOf(it) !== "active" || isDone(it.id));
  useLayoutEffect(() => setControlsShown(showControls), [showControls]);
  const firstCompose = neverUsed && composing && firstAction?.kind === "task" && !firstAction.createdOn;

  // Moving only exists where the order IS the manual one: in the date lens the day rules, and a "move" that changes
  // nothing visible would be a lying button.
  const canMove = isActiveView && !whenLens;

  // ---- mutations ----
  // N26: with the list filtered to a section, the new task is born in it: otherwise it would be born "without
  // section" and vanish from the filtered view as soon as saved (read as: "I created it and it disappeared").
  const applyViewSwitch = (target: SwitchTarget) => {
    if (target.type === "filter") {
      setFilter(target.filter);
      setDrawOpen(false);
      setDrawnItemId(null);
    } else if (target.type === "sectionFilter") {
      setSectionFilter(target.section);
      setDrawnItemId(null);
    } else {
      setCreateError(null);
    }
  };
  const requestSwitch = (target: SwitchTarget) => {
    switchConsumed.current = false;
    if (!needsSwitchConfirmation(ui, target)) applyViewSwitch(target);
    dispatch({ type: "switch", target });
  };
  const discardSwitch = () => {
    if (!switchTarget || switchConsumed.current) return;
    switchConsumed.current = true;
    applyViewSwitch(switchTarget);
    dispatch({ type: "discard-switch" });
  };
  const openComposer = (section = sectionFilter || PRINCIPAL_TASK_SECTION_ID) =>
    requestSwitch({ type: "compose", section });
  const startEdit = (it: SourceItem) =>
    dispatch({
      type: "edit",
      id: it.id,
      draft: {
        title: it.title,
        section: resolvedSectionOf(it),
        tone: strOf(it.payload.tone),
        note: strOf(it.payload.note),
        date: taskDate(it.payload),
        deadline: taskDeadline(it.payload),
        time: taskTime(it.payload),
        assignee: it.assignee_id ?? "",
        priority: taskPriority(it.payload),
        subtasks: taskSubtasks(it.payload),
        recurrence: taskRecurrence(it.payload)?.frequency ?? "",
        recurrenceInterval: taskRecurrence(it.payload)?.interval ?? 1,
        recurrenceDays: taskRecurrence(it.payload)?.days ?? [],
        recurrenceUntil: taskRecurrence(it.payload)?.until ?? "",
      },
    });
  const closeAll = () => dispatch({ type: "close" });
  const selectFilter = (next: Filter) => {
    if (next !== filter) requestSwitch({ type: "filter", filter: next });
  };
  const selectSection = (id: string) => {
    if (id !== sectionFilter) requestSwitch({ type: "sectionFilter", section: id });
  };
  const openDraw = () => {
    setDrawScope(sectionFilter || null);
    setDrawnItemId(null);
    setDrawOpen(true);
  };
  const chooseDrawScope = (scope: string | null) => {
    setDrawScope(scope);
    setDrawnItemId(null);
  };
  const drawTask = () => {
    setDrawnItemId(pickOpenTaskItem(drawItems, drawScope, isDone, Math.random, drawnItemId)?.id ?? null);
  };

  // The Picker trigger is ONE button that lives in two possible places: in the header of the /tasks route (where
  // REGRAS_DE_TELA §2 says screen actions live) or, without its own header, in the control bar. A portal instead of
  // duplicating the JSX: a single button, a single state, no chance of the two diverging. The slot is only looked
  // up AFTER mount: on the first render it does not exist.
  const [drawSlot, setDrawSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setDrawSlot(document.getElementById("tasks-hdr-draw"));
  }, []);
  const drawTrigger = (
    <button
      type="button"
      className={`${styles.page} tasks-draw-trigger`}
      aria-expanded={drawOpen}
      aria-controls="tasks-draw-panel"
      onClick={() => (drawOpen ? setDrawOpen(false) : openDraw())}
    >
      {t("tasks.drawOpen")}
    </button>
  );

  /**
   * `keepOpen` decides what happens AFTER saving a new task.
   *
   * T4 (GTD, 2026-07-18 analysis) made the editor stay open to dump several in a row. But finishing ONE task is the
   * common case, and the sheet stayed open demanding another (user report, 2026-08-05: they preferred the modal to
   * close, so tapping new task again is easy). So the GESTURE rules: tapping the button says "I'm done" and closes;
   * Enter, the gesture of someone typing, still opens the next one (section and date stay: it is the case of
   * dumping several for the same day; title, tone and note reset).
   *
   * With the row at the foot of the list this became really cheap: the saved task appears in the list right above
   * the field, so "and the next one" happens while looking at what just went in.
   *
   * The title enters the queue and the field clears in this gesture. Waiting for the write to return before
   * accepting the next Enter lost the task: the field did not disable, the click was discarded, and the late clear
   * erased what had already been typed over it. Closing the composer does not remove from the queue what was
   * already accepted.
   */
  // Repeated Enter (held key, or keydown and submit on the same touch) arrived twice with the same draft before the
  // re-render cleared the field, and became a duplicate task (#63 C2).
  const lastCreate = useRef<{ title: string; at: number } | null>(null);
  const createTask = (e: FormEvent, keepOpen = false) => {
    e.preventDefault();
    if ((e.nativeEvent as KeyboardEvent).isComposing) return;
    const title = draft.title.trim();
    if (!title) return;
    const now = Date.now();
    if (lastCreate.current && lastCreate.current.title === title && now - lastCreate.current.at < 800) return;
    lastCreate.current = { title, at: now };
    if (title.length > TASK_TITLE_MAX) {
      setCreateError(t("tasks.titleTooLong", { max: TASK_TITLE_MAX }));
      return;
    }
    setCreateError(null);
    const job: TaskCreateJob = {
      title,
      time: draft.time,
      input: {
        title,
        kind: "task",
        payload: {
          section: draft.section,
          tone: draft.tone,
          note: draft.note.trim(),
          date: draft.recurrence && !draft.date ? todayIso : draft.date,
          ...(draft.time ? { time: draft.time } : {}),
          ...(draft.deadline ? { deadline: draft.deadline } : {}),
          state: "active",
          ...(draft.priority ? { priority: draft.priority } : {}),
          ...(draft.subtasks.length ? { subtasks: draft.subtasks } : {}),
          ...(draft.recurrence ? { recurrence: recurrenceFromDraft(draft) } : {}),
        },
        assignee_id: draft.assignee || null,
      },
    };
    dispatch({ type: "created", keepOpen });
    if (firstAction?.kind === "task") void firstDraft.reset().catch(() => {});
    creates.push(job);
  };

  type BoardToast = { itemId: string; title: string; kind: "trash" | "keptDone" | "done"; sourceKey?: string };
  const [boardToast, setBoardToast] = useState<BoardToast | null>(null);
  const boardToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (boardToastTimer.current) clearTimeout(boardToastTimer.current);
    },
    [],
  );

  const showBoardToast = (toast: BoardToast) => {
    if (boardToastTimer.current) clearTimeout(boardToastTimer.current);
    setBoardToast(toast);
    boardToastTimer.current = setTimeout(() => setBoardToast(null), 5000);
  };

  const undoBoardToast = () => {
    if (!boardToast) return;
    if (boardToast.kind === "trash") {
      const it = items.find((row) => row.id === boardToast.itemId);
      if (it) updateItem.mutate({ itemId: it.id, payload: { ...it.payload, state: "active" } });
    } else if (boardToast.kind === "done" && boardToast.sourceKey) {
      toggle.mutate({ source_key: boardToast.sourceKey, done: false });
    }
    if (boardToastTimer.current) clearTimeout(boardToastTimer.current);
    setBoardToast(null);
  };

  /** Edit an existing task (sheet). Always closes: there is no "next" when editing. */
  const saveEdit = async (e: FormEvent) => {
    e.preventDefault();
    const title = draft.title.trim();
    if (!title || !editingId || editInFlight.current) return;
    if (title.length > TASK_TITLE_MAX) {
      setEditError(t("tasks.titleTooLong", { max: TASK_TITLE_MAX }));
      return;
    }
    editInFlight.current = true;
    setEditError(null);
    {
      // PATCH replaces the WHOLE payload on the server: preserves what the editor does not manage.
      const editingItem = items.find((i) => i.id === editingId);
      const base = editingItem?.payload ?? {};
      const wasDone = editingItem ? isDone(editingItem.id) : false;
      const previousKey = editingItem ? keyOf(editingItem.id) : "";
      const nextPayload: Record<string, unknown> = {
        ...base,
        section: draft.section,
        tone: draft.tone,
        note: draft.note.trim(),
        date: draft.recurrence && !draft.date ? todayIso : draft.date,
        time: draft.time || undefined,
        deadline: draft.deadline || undefined,
        ...(draft.priority ? { priority: draft.priority } : { priority: undefined }),
        subtasks: draft.subtasks,
        recurrence: recurrenceFromDraft(draft),
      };
      try {
        await updateItem.mutateAsync({
          itemId: editingId,
          title,
          payload: nextPayload,
          assignee_id: draft.assignee || null,
        });
        // In Done: if the completion key changes (turning a series on/off), migrates the check and notifies.
        // Without this the task "reopens" in the Open list without the person asking.
        if (wasDone && previousKey) {
          const wasRecurring = !!taskRecurrence(base);
          const nowRecurring = !!taskRecurrence(nextPayload);
          if (wasRecurring !== nowRecurring) {
            const nextOcc = nowRecurring
              ? typeof nextPayload.date === "string" && nextPayload.date
                ? nextPayload.date
                : todayIso
              : todayIso;
            const nextKey = taskCompletionKey(source.id, editingId, nextPayload, nextOcc);
            if (nextKey !== previousKey) {
              toggle.mutate({ source_key: previousKey, done: false });
              toggle.mutate({ source_key: nextKey, done: true });
            }
            showBoardToast({ itemId: editingId, title, kind: "keptDone" });
          }
        }
        dispatch({ type: "saved" });
        if (draft.time) askForRemindersAfterTimedSave();
      } catch {
        setEditError(t("tasks.saveError"));
      } finally {
        editInFlight.current = false;
      }
    }
  };

  /** Swipe left: the task goes to tomorrow, keeping whatever time it has. */
  const postpone = (it: SourceItem) =>
    updateItem.mutate({ itemId: it.id, payload: { ...it.payload, date: shiftIso(todayIso, 1) } });

  const setState = (it: SourceItem, state: string) => {
    updateItem.mutate({ itemId: it.id, payload: { ...it.payload, state } });
    if (state === "trashed") {
      showBoardToast({ itemId: it.id, title: it.title.trim() || t("tasks.untitled"), kind: "trash" });
    }
  };

  const markTaskDone = (it: SourceItem) => {
    const key = keyOf(it.id);
    toggle.mutate({ source_key: key, done: true });
    // Series: the next occurrence does not inherit checked subtasks (not even in "Complete anyway").
    if (taskRecurrence(it.payload)) {
      const cleared = resetSubtasks(it.payload);
      if (cleared !== it.payload) updateItem.mutate({ itemId: it.id, payload: cleared });
    }
    showBoardToast({ itemId: it.id, title: it.title.trim() || t("tasks.untitled"), kind: "done", sourceKey: key });
  };

  const toggleTask = (it: SourceItem) => {
    const next = !isDone(it.id);
    if (shouldWarnBeforeCompletion(it.payload, !next) && completionWarningId !== it.id) {
      setCompletionWarningId(it.id);
      return;
    }
    setCompletionWarningId(null);
    if (next) markTaskDone(it);
    else {
      toggle.mutate({ source_key: keyOf(it.id), done: false });
      if (boardToast?.kind === "done" && boardToast.itemId === it.id) setBoardToast(null);
    }
  };

  const toggleSubtask = (it: SourceItem, id: string, done: boolean) => {
    updateItem.mutate({ itemId: it.id, payload: updateSubtask(it.payload, id, done) });
  };

  /** Move one slot within the visible list: two PATCHes of ONE column (CONTRACTS §10). */
  const moveIn = (list: SourceItem[], index: number, dir: -1 | 1) => {
    for (const up of movePositions(
      list.map((i) => ({ id: i.id, position: i.position })),
      index,
      dir,
    )) {
      updateItem.mutate({ itemId: up.id, position: up.position });
    }
  };

  const archiveDone = () => {
    items
      .filter(
        (it) =>
          stateOf(it) === "active" && isDone(it.id) && (!sectionFilter || resolvedSectionOf(it) === sectionFilter),
      )
      .forEach((it) => setState(it, "archived"));
  };
  const emptyTrash = () => {
    items.filter((it) => stateOf(it) === "trashed").forEach((it) => deleteItem.mutate(it.id));
    setConfirmEmpty(false);
  };

  const cancelAddSection = () => {
    if (sectionPending) return;
    setAddingSection(false);
    setSectionName("");
    setSectionError(null);
  };
  const addSection = async (): Promise<boolean> => {
    const name = sectionName.trim();
    if (!name || sectionPending) return false;
    if (sections.some((s) => s.label === name)) {
      setSectionError(t("tasks.sectionExists"));
      return false;
    }
    const sec: TaskSection = { id: newClientSectionId(), label: name };
    setSectionPending(true);
    setSectionError(null);
    try {
      await updateSource.mutateAsync({ id: source.id, config: { ...source.config, sections: [...sections, sec] } });
      setAddingSection(false);
      setSectionName("");
      return true;
    } catch {
      setSectionError(t("tasks.sectionCreateError"));
      return false;
    } finally {
      setSectionPending(false);
    }
  };
  // Create a section from INSIDE the composer (direction A): creates (if new) and already selects it in the draft.
  // A repeated name does not duplicate: reuses the existing one and only selects it.
  const createSection = async (raw: string): Promise<boolean> => {
    const name = raw.trim();
    if (!name) return false;
    let sec = sections.find((s) => s.label === name);
    if (!sec) {
      sec = { id: newClientSectionId(), label: name };
      try {
        await updateSource.mutateAsync({ id: source.id, config: { ...source.config, sections: [...sections, sec] } });
      } catch {
        return false;
      }
    }
    dispatch({ type: "section", section: sec.id });
    return true;
  };
  /**
   * Deleting a section has TWO honest destinations for what was inside, and the person chooses: release the tasks
   * (the default, which the confirmation always promised) or take them along. "Along" here is the TRASH, not the
   * end: the app already has a trash with restore, and deleting for good what the user perhaps only wanted to
   * archive would be the only irreversible action of the board.
   */
  const removeSection = (id: string, levarTarefas = false) => {
    if (id === PRINCIPAL_TASK_SECTION_ID) return;
    setDrawnItemId(null);
    if (sectionFilter === id) setSectionFilter("");
    items
      .filter((it) => resolvedSectionOf(it) === id)
      .forEach((it) =>
        updateItem.mutate({
          itemId: it.id,
          payload: levarTarefas
            ? { ...it.payload, section: PRINCIPAL_TASK_SECTION_ID, state: "trashed" }
            : { ...it.payload, section: PRINCIPAL_TASK_SECTION_ID },
        }),
      );
    // N17: also releases the Area link (if any): the section no longer exists.
    const nextLinks = { ...sectionLinks };
    delete nextLinks[id];
    void updateSource.mutateAsync({
      id: source.id,
      config: { ...source.config, sections: sections.filter((s) => s.id !== id), section_links: nextLinks },
    });
  };

  const renderItem = (it: SourceItem, index: number, list: SourceItem[]) => (
    <TaskRow
      key={it.id}
      item={it}
      done={isDone(it.id)}
      filter={filter}
      todayIso={todayIso}
      locale={i18n.language}
      displayDate={occurrenceDateOf(it)}
      // filtered to a section: every visible row already belongs to it: the label on the row (or the group header,
      // in grouping by section) would keep repeating the obvious.
      hideSection={sectionGrouped || !!sectionFilter}
      // 0025: payload.section is the ID: the row shows the LABEL (never the id).
      sectionLabel={sectionLabelById.get(resolvedSectionOf(it)) ?? ""}
      assigneeName={it.assignee_id ? (assigneeNames.get(it.assignee_id) ?? "") : ""}
      canMove={canMove}
      isFirst={index === 0}
      isLast={index === list.length - 1}
      onMove={(dir) => moveIn(list, index, dir)}
      onToggle={() => toggleTask(it)}
      completionWarning={completionWarningId === it.id}
      onCompleteWithPending={() => {
        setCompletionWarningId(null);
        markTaskDone(it);
      }}
      onToggleSubtask={(id, done) => toggleSubtask(it, id, done)}
      onEdit={() => startEdit(it)}
      onPostpone={
        taskRecurrence(it.payload) || taskDate(it.payload) === shiftIso(todayIso, 1) ? undefined : () => postpone(it)
      }
      onTrash={() => setState(it, "trashed")}
      onRestore={() => {
        updateItem.mutate({ itemId: it.id, payload: { ...it.payload, state: "active" } });
      }}
      todayPinned={it.payload.today === true}
      onTodayPin={() =>
        updateItem.mutate({
          itemId: it.id,
          payload: {
            ...it.payload,
            today: it.payload.today !== true,
            ...(it.payload.today !== true ? { later: false } : {}),
          },
        })
      }
      selecting={selecting}
      selected={selected.has(it.id)}
      onSelect={() =>
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(it.id)) next.delete(it.id);
          else next.add(it.id);
          return next;
        })
      }
      later={it.payload.later === true}
      onLater={() =>
        updateItem.mutate({
          itemId: it.id,
          payload: {
            ...it.payload,
            later: it.payload.later !== true,
            ...(it.payload.later !== true ? { today: false } : {}),
          },
        })
      }
      t={t}
    />
  );

  const failedCreate = creates.failed;
  const createFailure = failedCreate ? (
    <CreateFailure
      title={failedCreate.title}
      queued={creates.pending.map((job) => job.title)}
      message={t("tasks.createError")}
      queuedLabel={t("tasks.createQueued")}
      retryLabel={t("common.retry")}
      onRetry={creates.retry}
    />
  ) : null;

  // There is NO longer a separate branch for the empty board (direction A, 2026-08-17). The empty board WAS a
  // 5-field form: arriving at Tasks was arriving at a demand, without being able to look or set up sections first
  // (user report: forced to create a task). Now it is the same board as always, with a quiet sentence in place of
  // the list and the two usual doors at hand. The path is still shown: it just stopped being mandatory.
  return (
    <div className={`${styles.page} tasks-board`} data-first-compose={firstCompose ? "1" : undefined}>
      {isActiveView && !firstCompose && (
        <button
          type="button"
          className={styles.quickAdd}
          onClick={() => {
            setFilter("open");
            openComposer();
          }}
        >
          {t("tasks.addTask")}
        </button>
      )}
      <TaskSyncStatus runtime={taskRuntime} state={taskConnection} />
      {firstDraft.error && firstAction?.kind === "task" && !firstAction.createdOn && (
        <p role="alert">{t("ob3.draftError")}</p>
      )}
      {!composing && createFailure}
      {/* ONE control row, not two (2026-08-17 audit): the "Open·Done + ···" bar was CENTERED (pushed by the
         toggle's margin-left:auto) and the section bar right below was LEFT ALIGNED: nothing in the shape said
         they were related, it read as an accident. And two whole rows of chrome before the 1st task is expensive
         on an 844px screen. Here it becomes a single header: section (structure, "where I am") on the left,
         state + "···" (view adjustment) on the right: the same left/right axis in both views (active AND
         archive/trash), so there is never anything to compare. */}
      {showControls && (
        <div className="tasks-controlbar">
          <div className="tasks-controlbar-left" ref={sectionControlsRef}>
            {isActiveView ? (
              <>
                {/* Section selector: filters the list (applies BEFORE grouping). The row stays while ALL chips fit.
                 So four short names remain direct, but two long names do not become a cut strip. On narrow
                 screens, or when the row really does not fit, it becomes a vertical menu: one tap opens, one tap
                 picks. */}
                {hasSections &&
                  (useSectionPicker ? (
                    <SectionPicker
                      sections={sections}
                      value={sectionFilter}
                      onChange={selectSection}
                      addingSection={addingSection}
                      sectionName={sectionName}
                      sectionPending={sectionPending}
                      sectionError={sectionError}
                      onSectionNameChange={setSectionName}
                      onStartAdd={() => {
                        setSectionError(null);
                        setAddingSection(true);
                      }}
                      onCommitAdd={addSection}
                      onCancelAdd={cancelAddSection}
                      t={t}
                    />
                  ) : (
                    <span
                      ref={sectionTabsRef}
                      className="tasks-toggle tasks-toggle--scroll"
                      role="tablist"
                      aria-label={t("tasks.sectionFilterLabel")}
                    >
                      <button
                        type="button"
                        role="tab"
                        className="tasks-toggle-btn"
                        data-active={sectionFilter === "" ? "1" : "0"}
                        aria-selected={sectionFilter === ""}
                        onClick={() => selectSection("")}
                      >
                        {t("tasks.allSections")}
                      </button>
                      {sections.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          role="tab"
                          className="tasks-toggle-btn"
                          data-active={sectionFilter === s.id ? "1" : "0"}
                          aria-selected={sectionFilter === s.id}
                          onClick={() => selectSection(s.id)}
                        >
                          {s.label}
                        </button>
                      ))}
                    </span>
                  ))}
                {/* Standalone create-section button: disappears on a phone when there is ALREADY a section (the
                 "ALL ▾" becomes the path: "+ new section" lives inside its menu, see SectionPickerPanel). It
                 stays here on desktop (pills, no space squeeze) and on a phone while there is NO section: then
                 it is the only thing on the line and must spell out the path. */}
                <div className="tasks-section-extras" ref={sectionExtrasRef}>
                  {!(useSectionPicker && hasSections) &&
                    (addingSection ? (
                      <SectionCreateForm
                        value={sectionName}
                        onChange={setSectionName}
                        onConfirm={addSection}
                        onCancel={cancelAddSection}
                        pending={sectionPending}
                        error={sectionError}
                        labels={{
                          name: t("tasks.sectionName"),
                          create: t("tasks.createSection"),
                          cancel: t("common.cancel"),
                        }}
                        compact
                      />
                    ) : (
                      <button
                        type="button"
                        className="tasks-addsec"
                        onClick={() => {
                          setSectionError(null);
                          setAddingSection(true);
                        }}
                      >
                        <span aria-hidden="true">+</span>
                        <span className="tasks-addsec-label">{t("tasks.newSection")}</span>
                      </button>
                    ))}
                  {selectedSection && selectedSection.id !== PRINCIPAL_TASK_SECTION_ID && (
                    <span className="tasks-section-actions">
                      <ObjectMenu ariaLabel={`${t("source.options")} · ${selectedSection.label}`}>
                        {(close) => (
                          <>
                            {/* The second exit only appears when there is something to take along: an empty section
                             does not need to ask about any task. */}
                            <ConfirmDelete
                              wrapClassName="eut-omenu-del"
                              label={t("tasks.deleteSection")}
                              triggerLabel={t("tasks.deleteSection")}
                              question={t("tasks.confirmDeleteSection")}
                              confirmLabel={t("tasks.keepTasks")}
                              altLabel={
                                sectionCount > 0
                                  ? t("tasks.deleteSectionWithTasks", { count: sectionCount })
                                  : undefined
                              }
                              onAlt={
                                sectionCount > 0
                                  ? () => {
                                      removeSection(selectedSection.id, true);
                                      close();
                                    }
                                  : undefined
                              }
                              onConfirm={() => {
                                removeSection(selectedSection.id);
                                close();
                              }}
                            />
                          </>
                        )}
                      </ObjectMenu>
                    </span>
                  )}
                </div>
              </>
            ) : (
              <span className="tasks-mode">
                <button type="button" className="tasks-mode-back" onClick={() => selectFilter("open")}>
                  ← {t("tasks.filter.open")}
                </button>
                <span className="tasks-mode-name">{t(`tasks.filter.${filter}`)}</span>
              </span>
            )}
          </div>

          <div className="tasks-controlbar-right">
            {isActiveView && (
              <>
                {/* Without a header slot (the case of /source/$id, which already has its own header) the button
                 stays here, as always. With a slot (/tasks) it moves to the top, next to Share, and gives the
                 section strip back the width it took. */}
                {!drawSlot && visible.length > 1 && drawTrigger}
                <span className={tabs.tabs} role="tablist" aria-label={t("tasks.viewLabel")}>
                  {(["open", "done"] as Filter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      role="tab"
                      aria-selected={filter === f}
                      onClick={() => selectFilter(f)}
                    >
                      {t(`tasks.filter.${f}`)}
                    </button>
                  ))}
                </span>
              </>
            )}

            <MoreMenu
              open={moreOpen}
              setOpen={setMoreOpen}
              lens={lens}
              onLens={setLens}
              filter={filter}
              onArchived={() => selectFilter("archived")}
              onTrash={() => selectFilter("trash")}
              onSelect={
                filter === "open" && visible.length > 0
                  ? () => {
                      setSelecting(true);
                      setSelected(new Set());
                    }
                  : undefined
              }
              t={t}
            />
          </div>
        </div>
      )}

      {drawSlot && isActiveView && visible.length > 1 && createPortal(drawTrigger, drawSlot)}

      {drawOpen && isActiveView && (
        <section id="tasks-draw-panel" className="tasks-draw-panel" aria-label={t("tasks.drawPanelTitle")}>
          <div className="tasks-draw-panel-head">
            <div>
              <h2>{t("tasks.drawPanelTitle")}</h2>
              <p>{t("help.draw")}</p>
              <p>{t("tasks.drawPanelBody")}</p>
            </div>
            <button type="button" className="tasks-draw-close" onClick={() => setDrawOpen(false)}>
              {t("tasks.closeDraw")}
            </button>
          </div>
          <div className="tasks-draw-choices" role="group" aria-label={t("tasks.drawScopeLabel")}>
            <button
              type="button"
              className="tasks-draw-choice"
              data-selected={drawScope === null ? "1" : "0"}
              aria-pressed={drawScope === null}
              onClick={() => chooseDrawScope(null)}
            >
              {t("tasks.allSections")}
            </button>
            {sections.map((section) => (
              <button
                key={section.id}
                type="button"
                className="tasks-draw-choice"
                data-selected={drawScope === section.id ? "1" : "0"}
                aria-pressed={drawScope === section.id}
                onClick={() => chooseDrawScope(section.id)}
              >
                {section.label}
              </button>
            ))}
          </div>
          <div className="tasks-draw-panel-foot">
            <button type="button" className="tasks-draw-go" disabled={!canDrawScope} onClick={drawTask}>
              {t("tasks.drawNow")}
            </button>
            {!canDrawScope && <span className="tasks-draw-empty">{t("tasks.drawEmpty")}</span>}
            {currentDrawnItem && (
              <p className="tasks-draw-result" role="status">
                <span>{t("tasks.drawResult")}</span>
                <b>{currentDrawnItem.title}</b>
              </p>
            )}
          </div>
        </section>
      )}

      {/* list */}
      <div className="tasks-rows" data-layout={sectionGrouped && (groups?.length ?? 0) > 1 ? "sections" : "list"}>
        {isEmpty && <p className="tasks-empty">{neverUsed ? t("tasks.nothingYet") : t(`tasks.empty.${filter}`)}</p>}
        {groups
          ? groups.map((g) => {
              const linked = g.deletable ? linkedAreaForSection(g.key) : null;
              const groupSection = sectionGrouped ? g.key : g.deletable ? g.key : "";
              const openCount = g.items.filter((it) => !isDone(it.id)).length;
              return (
                <div key={g.key} className="tasks-group">
                  <div className="tasks-group-head" role="heading" aria-level={2}>
                    <span className="tasks-group-name">{g.label}</span>
                    {filter === "open" && (
                      <span className="tasks-group-count">{t("tasks.openCount", { count: openCount })}</span>
                    )}
                    {linked && (
                      <span className="tasks-group-link" title={t("areaLink.linkedTo", { name: linked.name })}>
                        <span
                          className="tasks-group-link-dot"
                          style={{ background: linked.color }}
                          aria-hidden="true"
                        />
                        {linked.name}
                      </span>
                    )}
                    {/* deleting a section lives in the SAME ⋯ used by the rest of the app: it was a direct ✕
                       here, the only exception on the board. */}
                    {g.deletable && (
                      <ObjectMenu ariaLabel={`${t("source.options")} · ${g.label}`}>
                        {() => (
                          <ConfirmDelete
                            wrapClassName="eut-omenu-del"
                            label={t("tasks.deleteSection")}
                            triggerLabel={t("tasks.deleteSection")}
                            question={t("tasks.confirmDeleteSection")}
                            confirmLabel={t("tasks.keepTasks")}
                            onConfirm={() => removeSection(g.key)}
                          />
                        )}
                      </ObjectMenu>
                    )}
                  </div>
                  {g.items.length === 0 ? (
                    <p className="tasks-group-empty">{t("tasks.sectionEmpty")}</p>
                  ) : (
                    g.items.map((it, i) => renderItem(it, i, g.items))
                  )}
                  {sectionGrouped &&
                    filter === "open" &&
                    (composing && composeGroup === groupSection ? (
                      <TaskComposer
                        draft={draft}
                        setDraft={setDraft}
                        sections={sections}
                        todayIso={todayIso}
                        onCreateSection={createSection}
                        onSave={createTask}
                        onCancel={closeAll}
                        assignees={assigneeOptions}
                        isNew
                        error={createError}
                        createFailure={createFailure}
                        discardSwitch={switchTarget !== null}
                        onKeepEditing={() => dispatch({ type: "keep-editing" })}
                        onDiscardSwitch={discardSwitch}
                        t={t}
                      />
                    ) : groups.length > 1 ||
                      groupSection !== (sectionFilter || PRINCIPAL_TASK_SECTION_ID) ||
                      !isActiveView ||
                      firstCompose ? (
                      // With a single section, the top "Add task" already creates in it: the row repeated the
                      // action.
                      <button
                        type="button"
                        className="tasks-ghost tasks-ghost--task"
                        onClick={() => openComposer(groupSection)}
                      >
                        <span className="tasks-ghost-plus" aria-hidden="true">
                          +
                        </span>
                        <span className="tasks-ghost-label">{t("tasks.addTask")}</span>
                      </button>
                    ) : null)}
                </div>
              );
            })
          : ordered.map((it, i) => renderItem(it, i, ordered))}

        {/* Creating lives HERE, at the foot of the list, and not in a sheet over it: the ghost row opens in place
           (Google Keep), with the whole board visible above. Closed, it is one row; open, it is the title plus a
           row saying, in so many words, that the rest is OPTIONAL. Only in active views: you do not write in
           Archive/Trash. */}
        {filter === "open" &&
          !sectionGrouped &&
          (composing ? (
            <TaskComposer
              draft={draft}
              setDraft={setDraft}
              sections={sections}
              todayIso={todayIso}
              onCreateSection={createSection}
              onSave={createTask}
              onCancel={closeAll}
              assignees={assigneeOptions}
              isNew
              error={createError}
              createFailure={createFailure}
              discardSwitch={switchTarget !== null}
              onKeepEditing={() => dispatch({ type: "keep-editing" })}
              onDiscardSwitch={discardSwitch}
              t={t}
            />
          ) : (
            <button type="button" className="tasks-ghost tasks-ghost--task" onClick={() => openComposer()}>
              <span className="tasks-ghost-plus" aria-hidden="true">
                +
              </span>
              <span className="tasks-ghost-label">{t("tasks.addTask")}</span>
            </button>
          ))}
      </div>

      {/* EDIT stays in the sheet, and is the only case that opens a sheet. The form is the SAME component as at
         the foot of the list (one surface, one grammar): the only difference is that, when editing, fields that
         already have a value start open: what you stored does not hide behind a chip. The sheet comes from below
         on touch, from the side on desktop, with the live list behind. */}
      {editingId !== null && (
        <Sheet label={t("tasks.edit")} onClose={closeAll} className={styles.page}>
          <TaskComposer
            itemId={editingId ?? undefined}
            draft={draft}
            setDraft={setDraft}
            sections={sections}
            todayIso={todayIso}
            onCreateSection={createSection}
            onSave={saveEdit}
            onCancel={closeAll}
            assignees={assigneeOptions}
            isNew={false}
            pending={updateItem.isPending}
            error={editError}
            t={t}
          />
        </Sheet>
      )}

      {selecting && filter === "open" && (
        <BulkBar
          count={selected.size}
          sections={sections}
          t={t}
          onCancel={() => {
            setSelecting(false);
            setSelected(new Set());
          }}
          onApply={(action) => {
            const chosen = items.filter((it) => selected.has(it.id));
            for (const it of chosen) {
              if (action.kind === "done") {
                if (!isDone(it.id)) markTaskDone(it);
                continue;
              }
              const payload =
                action.kind === "today"
                  ? { ...it.payload, date: todayIso, later: false }
                  : action.kind === "tomorrow"
                    ? { ...it.payload, date: shiftIso(todayIso, 1), later: false }
                    : action.kind === "later"
                      ? { ...it.payload, later: true, today: false }
                      : action.kind === "section"
                        ? { ...it.payload, section: action.section }
                        : { ...it.payload, state: "trashed" };
              // A repeating series does not change date in bulk: the date is the start of the series.
              if ((action.kind === "today" || action.kind === "tomorrow") && taskRecurrence(it.payload)) continue;
              updateItem.mutate({ itemId: it.id, payload });
            }
            setSelecting(false);
            setSelected(new Set());
          }}
        />
      )}

      {/* contextual action footer */}
      {filter === "done" && doneActiveCount > 0 && (
        <button type="button" className="tasks-foot-btn" onClick={archiveDone}>
          {t("tasks.archiveDone", { count: doneActiveCount })}
        </button>
      )}
      {filter === "trash" &&
        visible.length > 0 &&
        (confirmEmpty ? (
          <span className="tasks-foot-confirm">
            <span className="tasks-foot-q">{t("tasks.confirmEmptyTrash")}</span>
            <button type="button" className="tasks-foot-btn danger" onClick={emptyTrash}>
              {t("tasks.emptyTrash")}
            </button>
            <button type="button" className="tasks-foot-btn" onClick={() => setConfirmEmpty(false)}>
              {t("tasks.cancel")}
            </button>
          </span>
        ) : (
          <button type="button" className="tasks-foot-btn danger" onClick={() => setConfirmEmpty(true)}>
            {t("tasks.emptyTrash")}
          </button>
        ))}

      {boardToast &&
        createPortal(
          <div className={styles.doneToast} role="status">
            <p className={styles.doneToastText}>
              {boardToast.kind === "trash"
                ? t("tasks.trashToast", { title: boardToast.title })
                : boardToast.kind === "done"
                  ? t("tasks.doneToast", { title: boardToast.title })
                  : t("tasks.keptDoneToast", { title: boardToast.title })}
            </p>
            {boardToast.kind !== "keptDone" && (
              <button type="button" className={styles.doneToastUndo} onClick={undoBoardToast}>
                {t("tasks.doneUndo")}
              </button>
            )}
            <button
              type="button"
              className={styles.doneToastClose}
              aria-label={t("common.close")}
              onClick={() => setBoardToast(null)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 14 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
              </svg>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

// PHONE section selector: vertical menu in place of the sideways-scrolling strip
// Shows the section you are in and opens the whole list with one tap. Reuses the "···" panel (.tasks-more-menu),
// with the same focus trap: without it Tab escapes behind the panel, which floats over the board. LEFT aligned,
// because the trigger lives on the left of the bar.
function SectionPicker({
  sections,
  value,
  onChange,
  addingSection,
  sectionName,
  sectionPending,
  sectionError,
  onSectionNameChange,
  onStartAdd,
  onCommitAdd,
  onCancelAdd,
  t,
}: {
  sections: TaskSection[];
  value: string;
  onChange: (id: string) => void;
  /**
   * "+ New section" lives IN HERE on a phone (not as a standalone button beside it): with sections already
   * existing, "ALL ▾" is already the path to manage sections: opening and creating stay in the same stop, instead
   * of two competing doors on the same narrow line.
   */
  addingSection: boolean;
  sectionName: string;
  sectionPending: boolean;
  sectionError: string | null;
  onSectionNameChange: (v: string) => void;
  onStartAdd: () => void;
  onCommitAdd: () => Promise<boolean>;
  onCancelAdd: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // closing the panel always disarms the pending "+ new section": useModalA11y's Esc runs in capture on document
  // and arrives BEFORE the input's onKeyDown, so cancelling there (not here) would never execute; centralizing the
  // reset in every exit of the panel covers that path too.
  const close = () => {
    if (sectionPending) return;
    setOpen(false);
    onCancelAdd();
  };
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", onDoc);
    return () => {
      document.removeEventListener("mousedown", onDoc);
    };
  }, [open]);

  const atual = value
    ? (sections.find((s) => s.id === value)?.label ?? t("tasks.allSections"))
    : t("tasks.allSections");

  return (
    <div className="tasks-secpick" ref={ref}>
      <button
        type="button"
        className="tasks-secpick-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("tasks.sectionFilterLabel")}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="tasks-secpick-now">{atual}</span>
        <span className="tasks-secpick-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <SectionPickerPanel
          sections={sections}
          value={value}
          onPick={(id) => {
            onChange(id);
            close();
          }}
          onClose={close}
          addingSection={addingSection}
          sectionName={sectionName}
          sectionPending={sectionPending}
          sectionError={sectionError}
          onSectionNameChange={onSectionNameChange}
          onStartAdd={onStartAdd}
          onCommitAdd={onCommitAdd}
          onCancelAdd={onCancelAdd}
          t={t}
        />
      )}
    </div>
  );
}

function SectionPickerPanel({
  sections,
  value,
  onPick,
  onClose,
  addingSection,
  sectionName,
  sectionPending,
  sectionError,
  onSectionNameChange,
  onStartAdd,
  onCommitAdd,
  onCancelAdd,
  t,
}: {
  sections: TaskSection[];
  value: string;
  onPick: (id: string) => void;
  onClose: () => void;
  addingSection: boolean;
  sectionName: string;
  sectionPending: boolean;
  sectionError: string | null;
  onSectionNameChange: (v: string) => void;
  onStartAdd: () => void;
  onCommitAdd: () => Promise<boolean>;
  onCancelAdd: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const panelRef = useModalA11y<HTMLDivElement>(onClose);
  const linha = (id: string, label: string) => (
    <button
      key={id || "__all"}
      type="button"
      role="menuitemradio"
      aria-checked={value === id}
      className="tasks-more-item"
      onClick={() => onPick(id)}
    >
      <span className="tasks-more-check" aria-hidden="true">
        {value === id ? "✓" : ""}
      </span>
      {label}
    </button>
  );

  return (
    <div ref={panelRef} className="tasks-more-menu tasks-more-menu--left" role="menu" tabIndex={-1}>
      {linha("", t("tasks.allSections"))}
      {sections.map((s) => linha(s.id, s.label))}
      <span className="tasks-more-sep" role="separator" />
      {/* "+ new section" lives here: not as a standalone button next to "ALL ▾" (it competed too much in an
         already tight row at 390px). Whoever sees the section list sees the path to create one more; whoever has
         NO section yet still sees "+ section" spelled out outside this menu (this list does not even exist in
         that case: see TasksBoard). */}
      {addingSection ? (
        <SectionCreateForm
          value={sectionName}
          onChange={onSectionNameChange}
          onConfirm={onCommitAdd}
          onCancel={onCancelAdd}
          pending={sectionPending}
          error={sectionError}
          labels={{ name: t("tasks.sectionName"), create: t("tasks.createSection"), cancel: t("common.cancel") }}
          compact
        />
      ) : (
        <button type="button" role="menuitem" className="tasks-more-item" onClick={onStartAdd}>
          <span className="tasks-more-check" aria-hidden="true">
            +
          </span>
          {t("tasks.newSection")}
        </button>
      )}
    </div>
  );
}

// "···": discreet menu with what is rare (lens, archive, trash)
// Focus trap (a11y): the panel floats over the board (position: absolute, tasks.module.css): without a trap, Tab
// escaped behind it. `MoreMenuPanel` only mounts while `open`, so `useModalA11y` captures the "···" button as the
// trigger, keeps Tab inside the panel and returns focus to it on close (same pattern as
// AreaShared/EventDialog/Planner FrameMenu).
function MoreMenu({
  open,
  setOpen,
  lens,
  onLens,
  filter,
  onArchived,
  onTrash,
  onSelect,
  t,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  lens: Lens;
  onLens: (l: Lens) => void;
  filter: Filter;
  onArchived: () => void;
  onTrash: () => void;
  onSelect?: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => {
      document.removeEventListener("mousedown", onDoc);
    };
  }, [open, setOpen]);

  return (
    <div className="tasks-more" ref={ref}>
      <button
        type="button"
        className="tasks-more-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("tasks.more")}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true">···</span>
      </button>
      {open && (
        <MoreMenuPanel
          lens={lens}
          onLens={onLens}
          filter={filter}
          onArchived={onArchived}
          onTrash={onTrash}
          onSelect={onSelect}
          t={t}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function MoreMenuPanel({
  lens,
  onLens,
  filter,
  onArchived,
  onTrash,
  onSelect,
  t,
  onClose,
}: {
  lens: Lens;
  onLens: (l: Lens) => void;
  filter: Filter;
  onArchived: () => void;
  onTrash: () => void;
  onSelect?: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
  onClose: () => void;
}) {
  const panelRef = useModalA11y<HTMLDivElement>(onClose);
  const pick = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <div ref={panelRef} className="tasks-more-menu" role="menu" tabIndex={-1}>
      {/* lens: TWO reading axes, neither a ranking (the "urgency" sorting, which ranked by tone, left this place:
         see the file header) */}
      {(LENSES as Lens[]).map((l) => (
        <button
          key={l}
          type="button"
          role="menuitemradio"
          aria-checked={lens === l}
          className="tasks-more-item"
          onClick={pick(() => onLens(l))}
        >
          <span className="tasks-more-check" aria-hidden="true">
            {lens === l ? "✓" : ""}
          </span>
          {t(`tasks.lens.${l}`)}
        </button>
      ))}
      <span className="tasks-more-sep" role="separator" />
      {onSelect && (
        <button type="button" role="menuitem" className="tasks-more-item" onClick={pick(onSelect)}>
          <span className="tasks-more-check" aria-hidden="true" />
          {t("tasks.bulk.start")}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className="tasks-more-item"
        data-active={filter === "archived" ? "1" : "0"}
        onClick={pick(onArchived)}
      >
        <span className="tasks-more-check" aria-hidden="true">
          {filter === "archived" ? "✓" : ""}
        </span>
        {t("tasks.filter.archived")}
      </button>
      <button
        type="button"
        role="menuitem"
        className="tasks-more-item"
        data-active={filter === "trash" ? "1" : "0"}
        onClick={pick(onTrash)}
      >
        <span className="tasks-more-check" aria-hidden="true">
          {filter === "trash" ? "✓" : ""}
        </span>
        {t("tasks.filter.trash")}
      </button>
    </div>
  );
}

// Task row

/** "today" · "tomorrow" · the date in the account's format: the day said quietly. Never "N days overdue". */
function whenLabel(
  iso: string,
  todayIso: string,
  locale: string,
  temporal: TemporalPreferences,
  t: (k: string) => string,
): string {
  const kind = whenKind(iso, todayIso);
  if (kind === "today") return t("tasks.whenToday");
  if (kind === "tomorrow") return t("tasks.whenTomorrow");
  return formatDayMonth(dateFromIso(iso), locale, temporal, dateFromIso(todayIso));
}

/** "due today" · "due tomorrow" · "due 06/11": said quietly, like the date. */
function deadlineLabel(
  iso: string,
  todayIso: string,
  locale: string,
  temporal: TemporalPreferences,
  t: (k: string, o?: Record<string, unknown>) => string,
): string {
  const kind = whenKind(iso, todayIso);
  if (kind === "today") return t("tasks.deadlineToday");
  if (kind === "tomorrow") return t("tasks.deadlineTomorrow");
  return t("tasks.deadlineMark", { when: whenLabel(iso, todayIso, locale, temporal, t) });
}

function TaskRow({
  item,
  done,
  filter,
  todayIso,
  locale,
  displayDate,
  hideSection,
  sectionLabel,
  canMove,
  isFirst,
  isLast,
  assigneeName,
  onMove,
  onToggle,
  onEdit,
  onTrash,
  onRestore,
  t,
  completionWarning,
  onCompleteWithPending,
  onToggleSubtask,
  onPostpone,
  todayPinned = false,
  onTodayPin,
  later = false,
  onLater,
  selecting = false,
  selected = false,
  onSelect,
}: {
  item: SourceItem;
  done: boolean;
  filter: Filter;
  todayIso: string;
  locale: string;
  displayDate: string;
  hideSection?: boolean;
  /** 0025: label ALREADY resolved (payload.section is an id: the row never shows the raw id). */
  sectionLabel: string;
  assigneeName: string;
  canMove: boolean;
  isFirst: boolean;
  isLast: boolean;
  onMove: (dir: -1 | 1) => void;
  onToggle: () => void;
  onEdit: () => void;
  todayPinned?: boolean;
  onTodayPin?: () => void;
  /** "For later": leaves Today without losing the date or the section. */
  later?: boolean;
  onLater?: () => void;
  /** Bulk selection mode: the box and the row tap mark the selection, they neither complete nor edit. */
  selecting?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  onTrash: () => void;
  onRestore: () => void;
  completionWarning: boolean;
  onCompleteWithPending: () => void;
  onToggleSubtask: (id: string, done: boolean) => void;
  /** Swipe left: moves to tomorrow. Absent when not applicable (series, already tomorrow). */
  onPostpone?: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const temporal = useAccountTemporal();
  const tone = strOf(item.payload.tone);
  const note = strOf(item.payload.note);
  const section = hideSection ? "" : sectionLabel;
  const date = displayDate;
  const time = date ? taskTime(item.payload) : "";
  const recurrence = taskRecurrence(item.payload);
  const kind = whenKind(date, todayIso);
  const deadline = taskDeadline(item.payload);
  const inactive = filter === "archived" || filter === "trash";
  const subtasks = taskSubtasks(item.payload);

  const overdue = !done && !inactive && kind === "past";
  const row = (
    <div
      className="tasks-row"
      data-done={done ? "1" : "0"}
      data-overdue={overdue ? "1" : "0"}
      style={tone ? ({ "--task-tone": `var(--tone-${tone})` } as CSSProperties) : undefined}
    >
      {/* the tone is color on the row: it becomes text for screen readers (color is never the only carrier, T8) */}
      {tone && <span className="eut-sr-only">{t(`tasks.tone.${tone}`)}</span>}

      {selecting ? (
        <label className="tasks-check-wrap" data-select="1">
          <input
            type="checkbox"
            className="tasks-check-input"
            checked={selected}
            onChange={onSelect}
            aria-label={`${t("tasks.bulk.pick")} · ${item.title}`}
          />
          <span className="tasks-check" aria-hidden="true">
            <span className="tasks-mark">✓</span>
          </span>
        </label>
      ) : inactive ? (
        <span className="tasks-row-state" aria-hidden="true">
          {done ? "✓" : "○"}
        </span>
      ) : (
        <label className="tasks-check-wrap">
          <input
            type="checkbox"
            className="tasks-check-input"
            checked={done}
            onChange={onToggle}
            aria-label={item.title}
          />
          <span className="tasks-check" aria-hidden="true">
            <span className="tasks-mark">✓</span>
          </span>
        </label>
      )}

      <div
        className="tasks-row-body"
        data-toggle={inactive ? "0" : "1"}
        onClick={selecting ? onSelect : inactive ? undefined : onEdit}
      >
        {/* Title/body opens editing; the box on the left completes. Clicking the name completed by mistake and
           hid the edit gesture. */}
        <div className="tasks-row-title" data-untitled={item.title.trim() ? undefined : "1"}>
          {item.title.trim() || t("tasks.untitled")}
        </div>
        {(note || section || date || assigneeName || recurrence || later || deadline) && (
          <div className="tasks-row-meta">
            {later && <span className="tasks-row-section">{t("tasks.laterMark")}</span>}
            {deadline && (
              <span className="tasks-row-when" data-kind={deadline <= todayIso ? "today" : "soon"}>
                {deadlineLabel(deadline, todayIso, locale, temporal, t)}
              </span>
            )}
            {/* the when comes first in the meta: it is the fact that changes today's decision */}
            {date && (
              <span className="tasks-row-when" data-kind={kind}>
                {whenLabel(date, todayIso, locale, temporal, t)}
                {time ? ` · ${time}` : ""}
              </span>
            )}
            {recurrence && (
              <span className="tasks-row-repeat">
                ↻{" "}
                {recurrence.interval > 1
                  ? `${t("tasks.recurrenceEvery")} ${recurrence.interval} ${t(`tasks.recurrenceUnit.${recurrence.frequency}`, { count: recurrence.interval })}`
                  : t(`tasks.recurrence.${recurrence.frequency}`)}
              </span>
            )}
            {section && <span className="tasks-row-section">{section}</span>}
            {assigneeName && (
              <span className="tasks-row-assignee">
                {t("tasks.assigneeLabel")} <span>{assigneeName}</span>
              </span>
            )}
            {note && <span className="tasks-row-note">{note}</span>}
          </div>
        )}
        {taskPriority(item.payload) && (
          <span className="tasks-priority" data-priority={taskPriority(item.payload)}>
            {t(`tasks.priority.${taskPriority(item.payload)}`)}
          </span>
        )}
        {subtasks.length > 0 && (
          <div className="tasks-subtasks" onClick={(event) => event.stopPropagation()}>
            {subtasks.map((subtask) => (
              <label key={subtask.id} className="tasks-subtask">
                <input
                  type="checkbox"
                  checked={subtask.done}
                  onChange={(event) => onToggleSubtask(subtask.id, event.target.checked)}
                  aria-label={subtask.title}
                />
                <span data-done={subtask.done ? "1" : "0"}>{subtask.title}</span>
              </label>
            ))}
          </div>
        )}
        {completionWarning && (
          <div className="tasks-completion-warning" role="alert">
            <span>{t("tasks.pendingSubtasks")}</span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onCompleteWithPending();
              }}
            >
              {t("tasks.completeWithPending")}
            </button>
          </div>
        )}
      </div>

      {!selecting && (
        <div className="tasks-row-actions">
          {inactive ? (
            <button type="button" className="tasks-row-act" onClick={onRestore}>
              {t("tasks.restore")}
            </button>
          ) : (
            /* per-object management in the "⋯" (the app's single grammar): edit, move, send to trash */
            <ObjectMenu ariaLabel={`${t("tasks.rowOptions")} · ${item.title}`}>
              {(close) => (
                <>
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      onEdit();
                      close();
                    }}
                  >
                    {t("tasks.edit")}
                  </button>
                  {canMove && (
                    <>
                      <button
                        type="button"
                        className="eut-omenu-item"
                        role="menuitem"
                        disabled={isFirst}
                        onClick={() => {
                          onMove(-1);
                          close();
                        }}
                      >
                        ↑ {t("tasks.moveUp")}
                      </button>
                      <button
                        type="button"
                        className="eut-omenu-item"
                        role="menuitem"
                        disabled={isLast}
                        onClick={() => {
                          onMove(1);
                          close();
                        }}
                      >
                        ↓ {t("tasks.moveDown")}
                      </button>
                    </>
                  )}
                  {/* Pin to Today: with any pinned, Today shows only the pinned and the dated ones. */}
                  {onTodayPin && (
                    <button
                      type="button"
                      className="eut-omenu-item"
                      role="menuitem"
                      onClick={() => {
                        onTodayPin();
                        close();
                      }}
                    >
                      {todayPinned ? t("tasks.todayUnpin") : t("tasks.todayPin")}
                    </button>
                  )}
                  {onLater && (
                    <button
                      type="button"
                      className="eut-omenu-item"
                      role="menuitem"
                      onClick={() => {
                        onLater();
                        close();
                      }}
                    >
                      {later ? t("tasks.laterBack") : t("tasks.later")}
                    </button>
                  )}
                  {/* the trash is reversible (it has "Restore"), so the label says where it goes: deleting for
                     good only in "Empty trash", which does have confirmation */}
                  <button
                    type="button"
                    className="eut-omenu-item danger"
                    role="menuitem"
                    onClick={() => {
                      onTrash();
                      close();
                    }}
                  >
                    {t("tasks.toTrash")}
                  </button>
                </>
              )}
            </ObjectMenu>
          )}
        </div>
      )}
    </div>
  );
  // Touch gestures: right completes (or reopens), left moves to tomorrow, long press edits. The checkbox and the
  // row menu keep doing the same by touch, mouse and keyboard.
  return inactive || selecting ? (
    row
  ) : (
    <SwipeRow
      right={{ label: t(done ? "tasks.swipeReopen" : "tasks.swipeDone"), onTrigger: onToggle, tone: "done" }}
      left={onPostpone && !done ? { label: t("tasks.whenTomorrow"), onTrigger: onPostpone, tone: "later" } : undefined}
      onLongPress={onEdit}
    >
      {row}
    </SwipeRow>
  );
}

// Composer: the SAME surface to write and to edit
// The old form opened all five fields at once (title, when, section, tone, note) and nothing said which were
// required: arriving at Tasks was filling in a registration. Here only the TITLE starts open. The rest lives behind
// a row of chips under the word OPTIONAL, said and not implied, and each chip reveals its own control right below
// when tapped: the Google Keep gesture, where a note's extras are icons at its foot, never fields in the way of
// writing.
//
// Editing differs in ONE point: what already has a value starts revealed. Hiding behind a chip what the person
// stored would force them to hunt for their own data.

/** The optionals that open a panel. "today/tomorrow" are not included: they are one tap, no panel. */
type OptKey =
  "date" | "time" | "deadline" | "section" | "tone" | "note" | "assignee" | "priority" | "subtasks" | "recurrence";

function SubtasksEditor({
  subtasks,
  onChange,
  t,
}: {
  subtasks: TaskSubtask[];
  onChange: (value: TaskSubtask[]) => void;
  t: (key: string) => string;
}) {
  const [value, setValue] = useState("");
  const add = () => {
    if (!value.trim()) return;
    onChange([...subtasks, makeSubtask(value)]);
    setValue("");
  };
  return (
    <div className="tasks-opt-panel tasks-subtasks-editor">
      {subtasks.map((subtask, index) => (
        <div className="tasks-subtask-edit" key={subtask.id}>
          <input
            value={subtask.title}
            aria-label={t("tasks.subtaskTitle")}
            onChange={(event) =>
              onChange(
                subtasks.map((current, i) => (i === index ? { ...current, title: event.target.value } : current)),
              )
            }
          />
          <button type="button" onClick={() => onChange(subtasks.filter((current) => current.id !== subtask.id))}>
            {t("tasks.removeSubtask")}
          </button>
        </div>
      ))}
      <div className="tasks-subtask-add">
        <input
          value={value}
          placeholder={t("tasks.subtaskPlaceholder")}
          aria-label={t("tasks.subtaskPlaceholder")}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <button type="button" onClick={add}>
          {t("tasks.addSubtask")}
        </button>
      </div>
    </div>
  );
}

function CreateFailure({
  title,
  queued,
  message,
  queuedLabel,
  retryLabel,
  onRetry,
}: {
  title: string;
  queued: readonly string[];
  message: string;
  queuedLabel: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [title]);
  return (
    <div ref={ref} className="tasks-create-failure" role="alert">
      <p>
        <span>{message}</span>
        <span className="tasks-create-failure-title">{title}</span>
      </p>
      {queued.length > 0 && (
        <p>
          <span>{queuedLabel}</span>
          {queued.map((item, index) => (
            <span key={`${index}:${item}`} className="tasks-create-failure-title">
              {item}
            </span>
          ))}
        </p>
      )}
      <button type="button" onClick={onRetry}>
        {retryLabel}
      </button>
    </div>
  );
}

function TaskComposer({
  draft,
  setDraft,
  sections,
  todayIso,
  onSave,
  onCancel,
  onCreateSection,
  isNew,
  assignees,
  pending = false,
  error,
  createFailure,
  discardSwitch = false,
  onKeepEditing,
  onDiscardSwitch,
  t,
  itemId,
}: {
  /** Editing an existing task: enables its "Do not notify". */
  itemId?: string;
  draft: Draft;
  setDraft: (d: Draft) => void;
  sections: TaskSection[];
  todayIso: string;
  /** `keepOpen` only makes sense when creating: saves and leaves the row open for the next (see createTask). */
  onSave: (e: FormEvent, keepOpen?: boolean) => void | Promise<void>;
  onCancel: () => void;
  onCreateSection: (name: string) => Promise<boolean>;
  /** creating (not editing): changes the button label and enables the "and the next" Enter */
  isNew: boolean;
  assignees: { value: string; label: string }[];
  pending?: boolean;
  error?: string | null;
  /** Failure of the creation queue. The title is what the person wrote, outside `t()`. */
  createFailure?: ReactNode;
  discardSwitch?: boolean;
  onKeepEditing?: () => void;
  onDiscardSwitch?: () => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const composerLocale = useTranslation().i18n.language;
  const composerTemporal = useAccountTemporal();
  const tomorrowIso = shiftIso(todayIso, 1);
  const setDate = (d: string) =>
    setDraft({
      ...draft,
      date: draft.date === d ? "" : d,
      ...(draft.date === d ? { recurrence: "" as const, time: "" } : {}),
    });
  const otherDay = !!draft.date && draft.date !== todayIso && draft.date !== tomorrowIso;
  const [detailsOpen, setDetailsOpen] = useState(!isNew);

  // Opened by explicit choice. The initial state comes from the draft (on mount only): when editing, panels that
  // already have a value come open; when creating, everything starts closed.
  const [opened, setOpened] = useState<Set<OptKey>>(() => {
    const start = new Set<OptKey>();
    if (otherDay) start.add("date");
    if (draft.section) start.add("section");
    if (draft.tone) start.add("tone");
    if (draft.note) start.add("note");
    if (draft.assignee) start.add("assignee");
    if (draft.priority) start.add("priority");
    if (draft.deadline) start.add("deadline");
    if (draft.subtasks.length) start.add("subtasks");
    if (draft.recurrence) start.add("recurrence");
    if (draft.time) start.add("time");
    return start;
  });
  const isOpen = (k: OptKey) => opened.has(k);
  const togglePanel = (k: OptKey) =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const [addingSection, setAddingSection] = useState(false);
  const [newSection, setNewSection] = useState("");
  const [newSectionPending, setNewSectionPending] = useState(false);
  const [newSectionError, setNewSectionError] = useState<string | null>(null);
  const cancelSection = () => {
    if (newSectionPending) return;
    setAddingSection(false);
    setNewSection("");
    setNewSectionError(null);
  };
  const commitSection = async () => {
    const name = newSection.trim();
    if (!name || newSectionPending) return;
    setNewSectionPending(true);
    setNewSectionError(null);
    const accepted = await onCreateSection(name);
    setNewSectionPending(false);
    if (accepted) {
      setAddingSection(false);
      setNewSection("");
    } else {
      setNewSectionError(t("tasks.sectionCreateError"));
    }
  };

  // The composer lives at the FOOT of a list that may be long: on a phone it would be born below the fold, and the
  // person would tap "write task" without seeing anything happen. Only on creation: the edit sheet positions
  // itself.
  const boxRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (isNew) boxRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [isNew]);
  // Closing (Esc, Cancel, save) returns focus to whoever opened the editor; without this it fell on <body> and the
  // keyboard restarted from the top of the page (#63 B4). Read at render, before the title's autoFocus takes focus
  // into the editor.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    return () => {
      requestAnimationFrame(() => {
        const lost = !document.activeElement || document.activeElement === document.body;
        if (lost && opener?.isConnected) opener.focus();
      });
    };
  }, [opener]);

  const sectionLabel = sections.find((s) => s.id === draft.section)?.label ?? "";
  /** chip with a value says the value: "section · Home" instead of a lit "section" without saying which. */
  const withValue = (base: string, value: string) => (value ? `${base} · ${value}` : base);

  return (
    <form
      ref={boxRef}
      className={`tasks-editor${isNew ? " tasks-editor--inline" : ""}`}
      onSubmit={(e) => onSave(e)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        autoFocus
        className="tasks-editor-title"
        value={draft.title}
        maxLength={TASK_TITLE_MAX}
        placeholder={t("tasks.titlePlaceholder")}
        aria-label={t("tasks.titlePlaceholder")}
        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        // Enter = "and the next": saves without closing, for someone dumping a list from memory. The button is what
        // finishes. When EDITING there is no next, so Enter falls into the normal submit.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
          if (!isNew) return;
          e.preventDefault();
          onSave(e, true);
        }}
      />

      {/* The word OPTIONAL opens the row and applies to all details. */}
      {detailsOpen && (
        <div className="tasks-opts">
          <span className="tasks-opts-label" id="tasks-opt-label">
            {t("tasks.optional")}
          </span>
          <div className="tasks-opts-chips" role="group" aria-labelledby="tasks-opt-label">
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.date === todayIso ? "1" : "0"}
              aria-pressed={draft.date === todayIso}
              onClick={() => setDate(todayIso)}
            >
              {t("tasks.whenToday")}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.date === tomorrowIso ? "1" : "0"}
              aria-pressed={draft.date === tomorrowIso}
              onClick={() => setDate(tomorrowIso)}
            >
              {t("tasks.whenTomorrow")}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={otherDay ? "1" : "0"}
              aria-expanded={isOpen("date")}
              onClick={() => togglePanel("date")}
            >
              {t("tasks.optOtherDay")}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.time ? "1" : "0"}
              aria-expanded={isOpen("time")}
              onClick={() => togglePanel("time")}
            >
              {withValue(t("tasks.optTime"), draft.time)}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.section ? "1" : "0"}
              aria-expanded={isOpen("section")}
              onClick={() => togglePanel("section")}
            >
              {withValue(t("tasks.optSection"), sectionLabel)}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.tone ? "1" : "0"}
              aria-expanded={isOpen("tone")}
              onClick={() => togglePanel("tone")}
            >
              {withValue(t("tasks.optTone"), draft.tone ? t(`tasks.tone.${draft.tone}`) : "")}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.note ? "1" : "0"}
              aria-expanded={isOpen("note")}
              onClick={() => togglePanel("note")}
            >
              {t("tasks.optNote")}
            </button>
            {assignees.length > 0 && (
              <button
                type="button"
                className="tasks-opt-chip"
                data-active={draft.assignee ? "1" : "0"}
                aria-expanded={isOpen("assignee")}
                onClick={() => togglePanel("assignee")}
              >
                {t("tasks.optAssignee")}
              </button>
            )}
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.priority ? "1" : "0"}
              aria-expanded={isOpen("priority")}
              onClick={() => togglePanel("priority")}
            >
              {withValue(t("tasks.optPriority"), draft.priority ? t(`tasks.priority.${draft.priority}`) : "")}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.deadline ? "1" : "0"}
              aria-expanded={isOpen("deadline")}
              onClick={() => togglePanel("deadline")}
            >
              {withValue(
                t("tasks.optDeadline"),
                draft.deadline ? whenLabel(draft.deadline, todayIso, composerLocale, composerTemporal, t) : "",
              )}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.subtasks.length ? "1" : "0"}
              aria-expanded={isOpen("subtasks")}
              onClick={() => togglePanel("subtasks")}
            >
              {withValue(t("tasks.optSubtasks"), draft.subtasks.length ? String(draft.subtasks.length) : "")}
            </button>
            <button
              type="button"
              className="tasks-opt-chip"
              data-active={draft.recurrence ? "1" : "0"}
              aria-expanded={isOpen("recurrence")}
              onClick={() => togglePanel("recurrence")}
            >
              {withValue(t("tasks.optRecurrence"), draft.recurrence ? t(`tasks.recurrence.${draft.recurrence}`) : "")}
            </button>
          </div>
        </div>
      )}

      {/* Revealed panels. Each only exists while its chip is open: closed, they take no height, which is the
         point: the composer at rest is one field and one row. */}
      {detailsOpen && isOpen("date") && (
        <div className="tasks-opt-panel">
          <LocalDateInput
            className="tasks-editor-date"
            value={draft.date}
            ariaLabel={t("tasks.whenPick")}
            onChange={(value) =>
              setDraft({ ...draft, date: value, ...(!value ? { recurrence: "" as const, time: "" } : {}) })
            }
          />
          {draft.date && (
            <button
              type="button"
              className="tasks-when-clear"
              onClick={() => setDraft({ ...draft, date: "", recurrence: "", time: "" })}
            >
              {t("tasks.whenNone")}
            </button>
          )}
        </div>
      )}

      {/* Due date: by when it must be done. Does not touch the "when to do". */}
      {detailsOpen && isOpen("deadline") && (
        <div className="tasks-opt-panel">
          <LocalDateInput
            className="tasks-editor-date"
            value={draft.deadline}
            ariaLabel={t("tasks.deadlinePick")}
            onChange={(value) => setDraft({ ...draft, deadline: value })}
          />
          {draft.deadline && (
            <button type="button" className="tasks-when-clear" onClick={() => setDraft({ ...draft, deadline: "" })}>
              {t("tasks.deadlineNone")}
            </button>
          )}
        </div>
      )}

      {/* The time belongs to a day: picking a time without a date puts the task on today. */}
      {detailsOpen && isOpen("time") && (
        <div className="tasks-opt-panel">
          <input
            type="time"
            className="tasks-editor-date"
            value={draft.time}
            aria-label={t("tasks.timePick")}
            onChange={(e) =>
              setDraft({ ...draft, time: e.target.value, ...(e.target.value && !draft.date ? { date: todayIso } : {}) })
            }
          />
          {draft.time && (
            <button type="button" className="tasks-when-clear" onClick={() => setDraft({ ...draft, time: "" })}>
              {t("tasks.timeNone")}
            </button>
          )}
          {/* With a time, the task notifies at that time; here the person can silence just this one. */}
          {draft.time && itemId && isNativeApp() && <MuteToggle itemKey={muteKey("task", itemId)} />}
        </div>
      )}

      {detailsOpen && isOpen("section") && (
        <div className="tasks-opt-panel" role="group" aria-label={t("tasks.optSection")}>
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              className="tasks-opt-chip"
              data-active={draft.section === s.id ? "1" : "0"}
              aria-pressed={draft.section === s.id}
              onClick={() => setDraft({ ...draft, section: s.id })}
            >
              {s.label}
            </button>
          ))}
          {/* create a section WITHOUT leaving where you write: the complaint was having to choose among sections
             that only existed if you had left first to create them */}
          {addingSection ? (
            <SectionCreateForm
              value={newSection}
              onChange={setNewSection}
              onConfirm={commitSection}
              onCancel={cancelSection}
              pending={newSectionPending}
              error={newSectionError}
              labels={{ name: t("tasks.sectionName"), create: t("tasks.createSection"), cancel: t("common.cancel") }}
              nested
            />
          ) : (
            <button
              type="button"
              className="tasks-opt-chip tasks-opt-chip--new"
              onClick={() => {
                setNewSectionError(null);
                setAddingSection(true);
              }}
            >
              + {t("tasks.createSection")}
            </button>
          )}
        </div>
      )}

      {detailsOpen && isOpen("tone") && (
        <div className="tasks-opt-panel">
          <p className="tasks-tone-help">{t("help.tone")}</p>
          <div className="tasks-tone-pick" role="radiogroup" aria-label={t("tasks.tone")}>
            <button
              type="button"
              role="radio"
              aria-checked={draft.tone === ""}
              className="tasks-tone-dot"
              data-active={draft.tone === "" ? "1" : "0"}
              title={t("tasks.tone.none")}
              aria-label={t("tasks.tone.none")}
              onClick={() => setDraft({ ...draft, tone: "" })}
            />
            {TONES.map((tn: Tone) => (
              <button
                key={tn}
                type="button"
                role="radio"
                aria-checked={draft.tone === tn}
                className="tasks-tone-dot"
                data-active={draft.tone === tn ? "1" : "0"}
                style={{ color: `var(--tone-${tn})` }}
                title={t(`tasks.tone.${tn}`)}
                aria-label={t(`tasks.tone.${tn}`)}
                onClick={() => setDraft({ ...draft, tone: tn })}
              />
            ))}
            {/* v4 R4c: the name goes with the color: the eye also reads */}
            <span className="tasks-tone-name">{draft.tone ? t(`tasks.tone.${draft.tone}`) : t("tasks.tone.none")}</span>
          </div>
        </div>
      )}

      {detailsOpen && isOpen("priority") && (
        <div className="tasks-opt-panel" role="radiogroup" aria-label={t("tasks.optPriority")}>
          {(["", "low", "medium", "high"] as const).map((value) => (
            <button
              key={value || "none"}
              type="button"
              className="tasks-opt-chip"
              data-active={draft.priority === value ? "1" : "0"}
              aria-pressed={draft.priority === value}
              onClick={() => setDraft({ ...draft, priority: value as TaskPriority | "" })}
            >
              {value ? t(`tasks.priority.${value}`) : t("tasks.priority.none")}
            </button>
          ))}
        </div>
      )}

      {detailsOpen && isOpen("subtasks") && (
        <SubtasksEditor subtasks={draft.subtasks} onChange={(subtasks) => setDraft({ ...draft, subtasks })} t={t} />
      )}

      {detailsOpen && isOpen("recurrence") && (
        <div className="tasks-opt-panel" role="radiogroup" aria-label={t("tasks.optRecurrence")}>
          {(["", "daily", "weekly", "monthly", "yearly"] as const).map((value) => (
            <button
              key={value || "none"}
              type="button"
              role="radio"
              aria-checked={draft.recurrence === value}
              className="tasks-opt-chip"
              data-active={draft.recurrence === value ? "1" : "0"}
              onClick={() =>
                setDraft({
                  ...draft,
                  recurrence: value as TaskRecurrenceFrequency | "",
                  date: value && !draft.date ? todayIso : draft.date,
                })
              }
            >
              {value ? t(`tasks.recurrence.${value}`) : t("tasks.recurrence.none")}
            </button>
          ))}
        </div>
      )}
      {detailsOpen && isOpen("recurrence") && draft.recurrence && (
        <RecurrenceDetails draft={draft} setDraft={setDraft} t={t} />
      )}

      {detailsOpen && isOpen("note") && (
        <div className="tasks-opt-panel">
          {/* textarea (not input): Enter breaks the line to list several items. The form saves through the button. */}
          <textarea
            className="tasks-editor-note"
            rows={2}
            value={draft.note}
            placeholder={t("tasks.notePlaceholder")}
            aria-label={t("tasks.optNote")}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          />
        </div>
      )}

      {detailsOpen && isOpen("assignee") && assignees.length > 0 && (
        <div className="tasks-opt-panel">
          <Select
            className="tasks-editor-select eut-dropdown-field"
            ariaLabel={t("tasks.assigneeLabel")}
            value={draft.assignee}
            options={[{ value: "", label: t("tasks.noAssignee") }, ...assignees]}
            onChange={(value) => setDraft({ ...draft, assignee: value })}
          />
        </div>
      )}

      <div className="tasks-editor-actions">
        <button type="submit" className="tasks-editor-save" disabled={!draft.title.trim() || pending}>
          {isNew ? t("tasks.addAction") : t("tasks.save")}
        </button>
        <button type="button" className="tasks-editor-cancel" disabled={pending} onClick={onCancel}>
          {t("tasks.cancel")}
        </button>
        {isNew && (
          <button
            type="button"
            className="tasks-editor-details"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            {t("tasks.details")}
          </button>
        )}
      </div>
      {createFailure}
      {error && (
        <p className="tasks-editor-error" role="alert">
          {error}
        </p>
      )}
      {discardSwitch && (
        <div className="tasks-editor-discard" role="alert">
          <span>{t("tasks.discardPrompt")}</span>
          <button type="button" onClick={onKeepEditing}>
            {t("tasks.keepEditing")}
          </button>
          <button type="button" className="danger" onClick={onDiscardSwitch}>
            {t("tasks.discardAction")}
          </button>
        </div>
      )}
      {/* the shortcut is stated, not hidden: whoever dumps a whole list does not lose the way */}
      {isNew && <p className="tasks-editor-tip">{t("tasks.enterKeepsOpen")}</p>}
    </form>
  );
}

/** Repetition details: every N, weekdays (weekly) and the end date. Touch and keyboard. */
function RecurrenceDetails({
  draft,
  setDraft,
  t,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  t: (k: string, o?: Record<string, unknown>) => string;
}) {
  const locale = useTranslation().i18n.language;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  // 2026-11-01 was a Sunday: index 0 to 6 in Monday → Sunday order, like the app's week.
  const order = [1, 2, 3, 4, 5, 6, 0];
  const startDow = draft.date ? new Date(`${draft.date}T12:00:00Z`).getUTCDay() : null;
  const days = draft.recurrenceDays.length ? draft.recurrenceDays : startDow === null ? [] : [startDow];
  const toggleDay = (dow: number) => {
    const next = days.includes(dow) ? days.filter((d) => d !== dow) : [...days, dow];
    if (next.length) setDraft({ ...draft, recurrenceDays: next });
  };
  return (
    <div className="tasks-opt-panel tasks-recurrence-details">
      <label className="tasks-recurrence-every">
        <span>{t("tasks.recurrenceEvery")}</span>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          className="tasks-editor-date"
          value={draft.recurrenceInterval}
          onChange={(e) =>
            setDraft({ ...draft, recurrenceInterval: Math.min(365, Math.max(1, Number(e.target.value) || 1)) })
          }
        />
        <span>{t(`tasks.recurrenceUnit.${draft.recurrence}`, { count: draft.recurrenceInterval })}</span>
      </label>
      {draft.recurrence === "weekly" && (
        <div className="tasks-recurrence-days" role="group" aria-label={t("tasks.recurrenceDays")}>
          {order.map((dow) => (
            <button
              key={dow}
              type="button"
              className="tasks-opt-chip"
              aria-pressed={days.includes(dow)}
              data-active={days.includes(dow) ? "1" : "0"}
              onClick={() => toggleDay(dow)}
            >
              {weekday.format(new Date(Date.UTC(2026, 10, 1 + dow)))}
            </button>
          ))}
        </div>
      )}
      <div className="tasks-recurrence-until">
        <span>{t("tasks.recurrenceUntil")}</span>
        <LocalDateInput
          className="tasks-editor-date"
          value={draft.recurrenceUntil}
          ariaLabel={t("tasks.recurrenceUntil")}
          onChange={(value) => setDraft({ ...draft, recurrenceUntil: value })}
        />
        {draft.recurrenceUntil && (
          <button
            type="button"
            className="tasks-when-clear"
            onClick={() => setDraft({ ...draft, recurrenceUntil: "" })}
          >
            {t("tasks.recurrenceUntilNone")}
          </button>
        )}
      </div>
    </div>
  );
}

type BulkAction = { kind: "done" | "today" | "tomorrow" | "later" | "trash" } | { kind: "section"; section: string };

/** Bulk action bar: stays at the foot of the screen, with a touch target, and disappears on cancel or action. */
function BulkBar({
  count,
  sections,
  t,
  onCancel,
  onApply,
}: {
  count: number;
  sections: { id: string; label: string }[];
  t: (k: string, o?: Record<string, unknown>) => string;
  onCancel: () => void;
  onApply: (action: BulkAction) => void;
}) {
  const none = count === 0;
  return (
    <div className="tasks-bulk" role="toolbar" aria-label={t("tasks.bulk.label")}>
      <p className="tasks-bulk-count" role="status">
        {t("tasks.bulk.count", { count })}
      </p>
      <div className="tasks-bulk-actions">
        <button type="button" className="tasks-opt-chip" disabled={none} onClick={() => onApply({ kind: "done" })}>
          {t("tasks.bulk.done")}
        </button>
        <button type="button" className="tasks-opt-chip" disabled={none} onClick={() => onApply({ kind: "today" })}>
          {t("tasks.whenToday")}
        </button>
        <button type="button" className="tasks-opt-chip" disabled={none} onClick={() => onApply({ kind: "tomorrow" })}>
          {t("tasks.whenTomorrow")}
        </button>
        <button type="button" className="tasks-opt-chip" disabled={none} onClick={() => onApply({ kind: "later" })}>
          {t("tasks.later")}
        </button>
        {sections.length > 1 && (
          <Select
            value=""
            placeholder={t("tasks.bulk.section")}
            ariaLabel={t("tasks.bulk.section")}
            disabled={none}
            options={sections.map((section) => ({ value: section.id, label: section.label }))}
            onChange={(value) => {
              if (value) onApply({ kind: "section", section: value });
            }}
          />
        )}
        <button
          type="button"
          className="tasks-opt-chip"
          data-tone="danger"
          disabled={none}
          onClick={() => onApply({ kind: "trash" })}
        >
          {t("tasks.toTrash")}
        </button>
        <button type="button" className="tasks-opt-chip" onClick={onCancel}>
          {t("tasks.bulk.cancel")}
        </button>
      </div>
    </div>
  );
}
