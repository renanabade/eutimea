// src/features/today/TodayPage.tsx: MIRROR of the day (CONTRACTS §1), hero screen (DESIGN_HOOKS). Promotion of
// today² (2026-07-02, product decision): greeting by time of day + joke of the day, a SINGLE PANEL with no section
// labels ("nothing on Today is secondary"). The rhythm opens (frames for the parts of the day, no quick-add:
// structuring happens on its own page), Calendar and Tasks right after, other sources in sequence. Cards take the
// height of their own content. Today is ONLY a mirror: no navigation portals beyond each source's "open" (CRITERIOS
// §4).

import { displaySourceTitle } from "@/lib/sourceTitle";
import { NativeExtrasHint } from "./NativeExtrasHint";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { behindCandidates, comingCandidates, getItemsForDate, type BehindLine } from "@shared/engines";
import { DoneItem } from "@/components/DoneItem";
import {
  useSources,
  useCreateSource,
  useAddItem,
  useUpdateItem,
  useSetSourceToday,
  sourceColor,
  type SourceWithItems,
} from "@/lib/sources";
import { QuickAdd } from "@/components/QuickAdd";
import { useAuth } from "@/lib/auth";
import { isoDate } from "@shared/occurrence";
import { pausedOn } from "@shared/routinePause";
import { stableRequestId } from "@/lib/stableRequest";
import { useTodayPins } from "@/lib/todayPins";
import { arrangeTodayEntries, useTodayOrder } from "@/lib/todayOrder";
import { useScenarios, useActiveScenario, matchScenario } from "@/lib/scenarios";
import { primaryTaskSource } from "@/features/tasks/primary";
import { useDoneKeys, useToggleCompletion, useAccountStreak } from "@/lib/completion";
import { useAccountHint } from "@/lib/accountHints";
import { FriendsNavIcon } from "@/components/NavIcons";
import "@/components/FirstVisitHint.css";
import { useRhythmConnection } from "@/lib/rhythm";
import { hourInTimeZone, useNow, useToday } from "@/lib/useToday";
import { formatTodayDate } from "@/lib/temporal";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import { useAccountTemporal } from "@/lib/useTemporal";
import { calendarSourcesForToday } from "@/lib/calendarSources";
import { ComingDays } from "./ComingDays";
import { EmptyToday } from "./EmptyToday";
import { AccountStreak } from "./AccountStreak";
import { FriendsToday } from "./FriendsToday";
import { ShareRequests } from "@/features/share/ShareRequests";
import { useShareRequests } from "@/lib/shareRequests";
import { ReformNotice } from "./ReformNotice";
import { WhatsNewNotice } from "./WhatsNewNotice";
import { useProgressStage } from "@/lib/progressStage";
import { Link } from "@tanstack/react-router";
import { MilestoneOffer } from "./MilestoneOffer";
import { NoteTodayCard, NowTodayCard } from "./TodayExtras";
import { usePersistedChoice } from "@/lib/usePersisted";
import { ChoosePriorities, PrioritiesSheet, TodayPriorities, type PriorityCandidate } from "./TodayPriorities";
import {
  SourceCard,
  CalendarTodayCard,
  TasksTodayCard,
  taskSectionsToday,
  ShoppingTodayCard,
  WorkoutTodayCard,
  LivreHoje,
} from "./TodayCard";
import { TodayRhythmV2 } from "./TodayRhythmV2";
import { RhythmDoor } from "./RhythmDoor";
import { StartPath, contaSemNada } from "./StartPath";
import { useCategories } from "@/lib/categories";
import { MasonryGrid } from "@/components/MasonryGrid";
import { ProductValueMetrics } from "@/lib/productMetrics";
import { useTodayPaintTiming } from "@/lib/bootTiming";
import { rhythmSyncNotice } from "./rhythmSyncNotice";
import styles from "./today.module.css";

/** Part of the day by hour: madrugada/manha/tarde/noite → i18n key today.moment.* */
function getMomentKey(h: number): string {
  if (h < 6) return "madrugada";
  if (h < 12) return "manha";
  if (h < 18) return "tarde";
  return "noite";
}

const isScratch = (source: SourceWithItems) =>
  source.type === "list" && source.config.daily_scratch === true && !source.archived_at;

/**
 * Daily one-offs: the list is created on the first item typed, never on its own, with a fixed identity per account.
 * After that it lives on Today as a card and each item only counts for the day it was added.
 */
/**
 * Left behind: collapsed, no red and no counting days. It is also the daily review: tapping checks it off; on a
 * task, "Today" brings it into the day and "For later" removes it from Today.
 */
function BehindSection({
  lines,
  sources,
  onToggle,
  today,
}: {
  lines: BehindLine[];
  sources: SourceWithItems[];
  onToggle: (key: string, next: boolean) => void;
  today: string;
}) {
  const { t } = useTranslation();
  const byId = new Map(sources.map((source) => [source.id, source]));
  return (
    <details className={styles.behind}>
      <summary>{t("today.behind.title", { count: lines.length })}</summary>
      <p className={styles.behindHint}>{t("today.behind.review")}</p>
      <ul>
        {lines.map((line) => (
          <BehindRow
            key={line.source_key}
            line={line}
            source={byId.get(line.source_id)}
            onToggle={onToggle}
            today={today}
          />
        ))}
      </ul>
    </details>
  );
}

function BehindRow({
  line,
  source,
  onToggle,
  today,
}: {
  line: BehindLine;
  source?: SourceWithItems;
  onToggle: (key: string, next: boolean) => void;
  today: string;
}) {
  const { t } = useTranslation();
  const update = useUpdateItem(line.source_id);
  const item = source?.type === "tasks" ? source.items.find((entry) => entry.id === line.item_id) : undefined;
  return (
    <li>
      <DoneItem
        title={line.title}
        done={false}
        onToggle={() => onToggle(line.source_key, true)}
        color={source ? sourceColor(source) : undefined}
      />
      {item ? (
        <span className={styles.behindActions}>
          <button
            type="button"
            aria-label={`${t("today.behind.toToday")} · ${line.title}`}
            onClick={() => update.mutate({ itemId: item.id, payload: { ...item.payload, date: today } })}
          >
            {t("today.behind.toToday")}
          </button>
          <button
            type="button"
            aria-label={`${t("tasks.later")} · ${line.title}`}
            onClick={() => update.mutate({ itemId: item.id, payload: { ...item.payload, later: true } })}
          >
            {t("tasks.later")}
          </button>
        </span>
      ) : (
        source && <span className={styles.behindFrom}>{displaySourceTitle(source, t)}</span>
      )}
    </li>
  );
}

function ScratchStart() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const today = useToday();
  const create = useCreateSource(),
    add = useAddItem("");
  return (
    <section className="eut-today-scratch" aria-label={t("today.scratch.title")}>
      <QuickAdd
        placeholder={t("today.scratch.add")}
        label={t("today.scratch.start")}
        pending={create.isPending || add.isPending}
        onAdd={async (title) => {
          if (!user) return;
          const request_id = await stableRequestId("daily-scratch", user.id);
          const { source } = await create.mutateAsync({
            type: "list",
            title: t("today.scratch.title"),
            config: { daily_scratch: true },
            category_ids: [],
            request_id,
          });
          await add.mutateAsync({ targetSourceId: source.id, title, kind: "task", payload: { day: isoDate(today) } });
        }}
      />
    </section>
  );
}

export function TodayPage() {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const today = useToday();
  const accountZone = useAccountTimeZone();
  const temporal = useAccountTemporal();

  const sources = useSources();
  const categories = useCategories();
  const activeScenario = useActiveScenario();
  const { data: scenarioList } = useScenarios();
  const inScenario = (s: SourceWithItems) => matchScenario(s, activeScenario);
  const [calendarSplit] = usePersistedChoice<"0" | "1">("today_calendar_split", "0", ["0", "1"]);
  const { data: doneKeys } = useDoneKeys("");
  const toggle = useToggleCompletion("");
  const accountStreak = useAccountStreak().data;
  const progressStage = useProgressStage(accountStreak);
  const firstMarkHint = useAccountHint("today-first-mark");
  const { state: rhythmConnection } = useRhythmConnection();
  const { pinnedIds, isPinned } = useTodayPins();
  const { order: manualOrder, reorder } = useTodayOrder();

  const [picking, setPicking] = useState(false);
  const [freeReported, setFreeReported] = useState<Record<string, boolean>>({});
  const reportFree = useCallback(
    (id: string, free: boolean) => setFreeReported((p) => (p[id] === free ? p : { ...p, [id]: free })),
    [],
  );

  const hasShareRequest = (useShareRequests().data?.length ?? 0) > 0;
  const loading = sources.isLoading;
  useTodayPaintTiming(!loading && !sources.isUnavailable);
  if (sources.isUnavailable) {
    return (
      <section className={`${styles.page} ${styles.loadError} eut-today-msg`}>
        <h1 className="eut-type-page-title">{t("today.title")}</h1>
        <p role="alert">{t("today.loadError")}</p>
        <button type="button" className="eut-btn-outline" onClick={() => void sources.refetch()}>
          {t("common.retry")}
        </button>
      </section>
    );
  }
  if (loading) {
    return <p className={`${styles.page} eut-today-msg`}>{t("common.loading")}</p>;
  }

  // A paused routine (shared/routinePause.ts) leaves Today, the "free" rows and what was left behind.
  const resting = (s: SourceWithItems) => pausedOn(s, isoDate(today));
  const ENGINE_SEAT = new Set(["list", "tasks", "rhythm", "timetable", "planner", "cycle"]);
  const cards = (sources.data ?? [])
    // One-offs belong to the day, not to the routine: they show under any active routine.
    .filter(
      (s) => !s.hidden && !s.hide_today && ENGINE_SEAT.has(s.type) && !resting(s) && (inScenario(s) || isScratch(s)),
    )
    .map((s) => ({ source: s, lines: getItemsForDate(s, s.items, today) }))
    .sort((a, b) => a.source.position - b.source.position);

  const aindaSemNada = contaSemNada(sources.data ?? [], categories.data ?? []);

  const calendarSources = calendarSourcesForToday(sources.data ?? [], inScenario);
  const shoppingSources = (sources.data ?? [])
    .filter((s) => s.type === "shopping" && !s.hidden && !s.hide_today && inScenario(s))
    .sort((a, b) => a.position - b.position);
  const workoutSources = (sources.data ?? [])
    .filter((s) => s.type === "workout" && !s.hidden && !s.hide_today && !resting(s) && inScenario(s))
    .sort((a, b) => a.position - b.position);
  // Note and NOW also take up the grid, even when they are the only cards turned on in Today.
  const extraSources = (sources.data ?? []).filter(
    (s) =>
      (s.type === "note" || s.type === "picker") &&
      !s.hidden &&
      !s.hide_today &&
      !s.archived_at &&
      s.shared_role !== "member" &&
      (s.type === "note" || inScenario(s)),
  );
  // Hidden: what the person removed from Today, collapsed at the end, from where it comes back with one tap.
  const TODAY_TYPES = new Set([...ENGINE_SEAT, "workout", "shopping", "calendar"]);
  const hiddenFromToday = (sources.data ?? [])
    .filter((s) => s.hide_today && !s.hidden && !s.archived_at && TODAY_TYPES.has(s.type) && inScenario(s))
    .sort((a, b) => a.position - b.position);
  const hiddenSection = hiddenFromToday.length > 0 ? <HiddenFromToday sources={hiddenFromToday} /> : null;
  if (
    cards.length === 0 &&
    calendarSources.length === 0 &&
    shoppingSources.length === 0 &&
    workoutSources.length === 0 &&
    extraSources.length === 0
  ) {
    return <EmptyToday hasSources={(sources.data ?? []).some((s) => s.type !== "picker")}>{hiddenSection}</EmptyToday>;
  }

  const rhythm = cards.find((c) => c.source.type === "rhythm");
  // Left behind: an overdue task leaves the Tasks card and goes into its own section, only once.
  const behindAll = cards.flatMap((c) => behindCandidates(c.source, c.source.items, today));
  const behindIds = new Set(behindAll.map((line) => line.source_id + "|" + line.item_id));
  const taskCards = cards
    .filter((c) => c.source.type === "tasks")
    .map((c) => ({ ...c, lines: c.lines.filter((line) => !behindIds.has(c.source.id + "|" + line.item_id)) }));
  const primaryTasksId = primaryTaskSource(sources.data, activeScenario)?.id ?? null;
  // Daily one-offs stay outside the grid, right above "For today": they are the day's scratchpad.
  const scratchCard = cards.find((c) => isScratch(c.source));
  const others = cards.filter((c) => c !== rhythm && c !== scratchCard && c.source.type !== "tasks");

  const isDone = (key: string) => doneKeys?.has(key) ?? false;
  const onToggle = (key: string, next: boolean) => toggle.mutate({ source_key: key, done: next });
  const behind = behindAll.filter((line) => !isDone(line.source_key)).sort((a, b) => a.date.localeCompare(b.date));
  // Wait for the checks to arrive: without them, what was already done would flash in the list.
  const coming =
    doneKeys === undefined
      ? []
      : cards
          .flatMap((c) => comingCandidates(c.source, c.source.items, today))
          .filter((line) => !isDone(line.source_key))
          .sort((a, b) => a.date.localeCompare(b.date));
  const rhythmNotice = rhythmSyncNotice(rhythmConnection);
  // Priorities: picked from what Today already shows (Rhythm, tasks, lists and what was left behind).
  const priorityCandidates: PriorityCandidate[] = [];
  const seenKeys = new Set<string>();
  const addCandidates = (source: SourceWithItems, lines: { source_key: string; title: string }[]) => {
    for (const line of lines) {
      if (seenKeys.has(line.source_key)) continue;
      seenKeys.add(line.source_key);
      priorityCandidates.push({ source_key: line.source_key, title: line.title, color: sourceColor(source) });
    }
  };
  if (rhythm) addCandidates(rhythm.source, rhythm.lines);
  for (const card of [...taskCards, ...others, ...(scratchCard ? [scratchCard] : [])])
    addCandidates(card.source, card.lines);
  for (const line of behind) {
    const source = (sources.data ?? []).find((s) => s.id === line.source_id);
    if (source) addCandidates(source, [line]);
  }

  const priorities = { date: isoDate(today), candidates: priorityCandidates, isDone };

  const momentKey = getMomentKey(hourInTimeZone(now, accountZone));
  const activeName = activeScenario ? (scenarioList?.find((s) => s.id === activeScenario)?.name ?? null) : null;
  const dateCaption = `${formatTodayDate(today, i18n.language, temporal)}${activeName ? ` · ${activeName}` : ""}`;
  const nowMoment = momentKey === "madrugada" ? null : (momentKey as "manha" | "tarde" | "noite");

  const masonryEntries: { id: string; position: number; node: ReactNode }[] = [
    ...(calendarSplit === "1"
      ? calendarSources.map((source) => ({
          id: source.id,
          position: source.position,
          node: (
            <CalendarTodayCard
              key={source.id}
              source={source}
              sources={[source]}
              date={today}
              isDone={isDone}
              onToggle={onToggle}
              onFree={reportFree}
            />
          ),
        }))
      : []),
    ...extraSources.map((source) => ({
      id: source.id,
      position: source.position,
      node:
        source.type === "note" ? (
          <NoteTodayCard key={source.id} source={source} />
        ) : (
          <NowTodayCard key={source.id} source={source} />
        ),
    })),
    ...(calendarSplit !== "1" && calendarSources.length
      ? [
          {
            id: calendarSources[0]!.id,
            position: calendarSources[0]!.position,
            node: (
              <CalendarTodayCard
                key="calendar-seat"
                source={calendarSources[0]!}
                sources={calendarSources}
                date={today}
                isDone={isDone}
                onToggle={onToggle}
                onFree={reportFree}
              />
            ),
          },
        ]
      : []),
    // Board with more than one tab that has something for today: one card per tab, with the tab's name.
    ...taskCards.flatMap(({ source, lines }) => {
      const sections = taskSectionsToday(source, lines);
      const split = sections.length > 1 && sections.every((section) => section.label);
      return (split ? sections : [null]).map((section, index) => ({
        id: section ? `${source.id}:${section.id}` : source.id,
        position: source.position + index / 100,
        node: (
          <TasksTodayCard
            key={section ? `${source.id}:${section.id}` : source.id}
            source={source}
            lines={section ? section.lines : lines}
            section={section ?? undefined}
            ready={doneKeys !== undefined}
            isPrimary={source.id === primaryTasksId}
            isDone={isDone}
            onToggle={onToggle}
            onFree={reportFree}
          />
        ),
      }));
    }),
    ...others.map(({ source, lines }) => ({
      id: source.id,
      position: source.position,
      node: (
        <SourceCard
          key={source.id}
          source={source}
          lines={lines}
          isDone={isDone}
          onToggle={onToggle}
          onFree={reportFree}
        />
      ),
    })),
    ...workoutSources.map((source) => ({
      id: source.id,
      position: source.position,
      node: (
        <WorkoutTodayCard
          key={source.id}
          source={source}
          date={today}
          isDone={isDone}
          onToggle={onToggle}
          onFree={reportFree}
        />
      ),
    })),
    ...shoppingSources.map((source) => ({
      id: source.id,
      position: source.position,
      node: (
        <ShoppingTodayCard key={source.id} source={source} isDone={isDone} onToggle={onToggle} onFree={reportFree} />
      ),
    })),
  ];
  const orderedMasonry = arrangeTodayEntries(masonryEntries, pinnedIds, manualOrder);
  const reorderCard = (sourceId: string, targetId: string) => {
    // A pinned card stays on top. Dragging reorders within the same group; to cross the boundary, just pin or unpin
    // on the card itself.
    if (isPinned(sourceId) !== isPinned(targetId)) return;
    reorder(
      orderedMasonry.map((entry) => entry.id),
      sourceId,
      targetId,
    );
  };

  return (
    <section className={`${styles.page} eut-today-shell`}>
      <ProductValueMetrics />
      <div className="eut-today-content">
        <header className="eut-hero">
          <div className="eut-hero-titles">
            <h1 className="eut-hero-headline eut-type-page-title">{t("today.title")}</h1>
            <p className="eut-hero-caption">{dateCaption}</p>
          </div>
          {accountStreak && !accountStreak.progress_hidden && (
            <Link
              to="/statistics"
              search={{ tab: "friends" } as never}
              className="eut-friends-shortcut"
              aria-label={t(hasShareRequest ? "friends.openShortcutRequest" : "friends.openShortcut")}
              data-request={hasShareRequest ? "1" : undefined}
              title={t("friends.title")}
            >
              <FriendsNavIcon size={20} />
            </Link>
          )}
          <AccountStreak
            hasPractice={!!rhythm && rhythm.source.items.some((item) => item.kind !== "anchor" && !item.hidden)}
          />
        </header>

        <ReformNotice />
        <WhatsNewNotice
          hasRhythmItem={
            !aindaSemNada &&
            (sources.data ?? []).some(
              (source) => source.type === "rhythm" && source.items.some((item) => item.kind !== "anchor"),
            )
          }
        />
        <TodayPriorities {...priorities} onToggle={onToggle} onEdit={() => setPicking(true)} />
        {picking && <PrioritiesSheet {...priorities} onClose={() => setPicking(false)} />}

        {rhythm ? (
          <div className="eut-today-rhythm">
            <TodayRhythmV2
              source={rhythm.source}
              lines={rhythm.lines}
              isDone={isDone}
              onToggle={onToggle}
              nowMoment={nowMoment}
              dayProgress={
                !!accountStreak && !accountStreak.progress_hidden && !!progressStage && progressStage !== "day1"
              }
            />
          </div>
        ) : null}
        {!aindaSemNada &&
          !!rhythm &&
          rhythm.lines.length > 0 &&
          !!accountStreak &&
          !accountStreak.progress_hidden &&
          accountStreak.current === 0 &&
          accountStreak.best === 0 &&
          !accountStreak.today_credited &&
          !firstMarkHint.seen && (
            <aside className="eut-hint" aria-label={t("first.help")}>
              <p className="eut-hint-text" role="status">
                {t("today.firstMarkHint")}
              </p>
              <button type="button" className="eut-hint-dismiss" onClick={firstMarkHint.dismiss}>
                {t("first.dismiss")}
              </button>
            </aside>
          )}
        {behind.length > 0 && (
          <BehindSection lines={behind} sources={sources.data ?? []} onToggle={onToggle} today={isoDate(today)} />
        )}
        {toggle.isError ? (
          <p className="eut-today-completion-error" role="alert">
            {t("today.completionError")}
          </p>
        ) : null}
        {rhythmNotice === "error" ? (
          <p className="eut-today-completion-error" role="alert">
            {t("today.rhythmSyncError")}
          </p>
        ) : null}
        {rhythmNotice === "offline" ? (
          <p className="eut-today-completion-pending" role="status">
            {t("today.rhythmOffline")}
          </p>
        ) : null}

        {/* THE PATH SURVIVES THE FIRST VISIT (2026-09-08). Opening Calendar or Tasks ONCE creates that screen's
           singleton source, and that was enough for Today to stop being the first-access one: "Your Today is
           still blank" turned into "Free today · Calendar · no events", taking away the two gestures that teach
           the product. The account still had nothing in it, so whoever only clicked through the tabs to see what
           they were lost the path forever. Same fix the Rhythm entry got on 2026-09-03, for the same reason. The
           condition is "there is NOTHING inside": no folder and no source with an item. Whoever has already
           created anything sees no invitation. */}
        {aindaSemNada && <StartPath />}
        {!aindaSemNada && !rhythm && <RhythmDoor />}

        {scratchCard && (
          <div className="eut-today-scratch">
            <SourceCard source={scratchCard.source} lines={scratchCard.lines} isDone={isDone} onToggle={onToggle} />
          </div>
        )}
        <div className={styles.dayActions}>
          {!aindaSemNada && !(sources.data ?? []).some(isScratch) && <ScratchStart />}
          <ChoosePriorities {...priorities} onOpen={() => setPicking(true)} />
        </div>

        {masonryEntries.length > 0 ? (
          <section className="eut-today-board" aria-label={t("today.title")}>
            <header className="eut-today-section-head">
              <h2>{t("today.sourcesTitle")}</h2>
            </header>
            <MasonryGrid
              className="eut-sources-grid"
              itemIds={orderedMasonry.map((entry) => entry.id)}
              onReorder={reorderCard}
              canReorder={(sourceId, targetId) => isPinned(sourceId) === isPinned(targetId)}
            >
              {orderedMasonry.map((e) => e.node)}
            </MasonryGrid>
          </section>
        ) : null}

        {/* Read-only: comes after what there is to check today. */}
        <ComingDays lines={coming} sources={sources.data ?? []} today={today} />

        {/* Social and invitations come after what there is to check today (Rhythm and For today). */}
        <div className="eut-today-after">
          <ShareRequests />
          <FriendsToday />
          {/* One invitation at a time: the friend's awaits a response, the app's wait. */}
          {!hasShareRequest && <NativeExtrasHint />}
          {!hasShareRequest && <MilestoneOffer />}
        </div>

        <LivreHoje
          sources={[...others, ...taskCards]
            .map((c) => c.source)
            .concat(calendarSources.slice(0, 1), workoutSources, shoppingSources)
            .filter((s) => freeReported[s.id])}
        />
        {hiddenSection}
        {!aindaSemNada && (
          <p className={styles.addCard}>
            <Link to="/areas">+ {t("cards.add")}</Link>
          </p>
        )}
      </div>
    </section>
  );
}

function HiddenFromToday({ sources }: { sources: SourceWithItems[] }) {
  const { t } = useTranslation();
  const setToday = useSetSourceToday();
  return (
    <details className="eut-today-hidden">
      <summary>
        {t("today.hiddenTitle")} <span className="eut-today-hidden-count">{sources.length}</span>
      </summary>
      <ul>
        {sources.map((source) => (
          <li key={source.id}>
            <span>{displaySourceTitle(source, t)}</span>
            <button
              type="button"
              className="eut-btn-outline"
              disabled={setToday.isPending}
              aria-label={t("today.showAgainNamed", { name: displaySourceTitle(source, t) })}
              onClick={() => setToday.mutate({ id: source.id, show: true })}
            >
              {t("today.showAgain")}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
