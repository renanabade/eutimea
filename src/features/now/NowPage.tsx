// src/features/now/NowPage.tsx: NOW (CONTRACTS §12): picks ONE activity from the pool. The pool is a canonical
// 'picker' source, found or created here and managed by a button in the tab ITSELF (a 'picker' is not created in
// Areas). "Pick another" re-picks EXCLUDING the current one. Ephemeral state. The page EXPLAINS what it is
// (2026-07-07 decision): a door for when you are stuck, in a crisis or panic, or do not know what to do: it picks
// ONE good thing you like. NOW starts EMPTY and the empty state welcomes and invites saving the first activity.

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSources, useCreateSource, useAddItem, useDeleteItem, type SourceWithItems } from "@/lib/sources";
import { useAuth } from "@/lib/auth";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { AppBackButton } from "@/components/AppBackButton";
import "./now.css";

interface PoolItem {
  id: string;
  title: string;
  color: string; // tone/category color (--t)
}
type Phase = "drawn" | "accepted" | "done";

function drawFrom(pool: PoolItem[], excludeId?: string): PoolItem | null {
  if (pool.length === 0) return null;
  const candidates = excludeId && pool.length > 1 ? pool.filter((i) => i.id !== excludeId) : pool;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

// Suggestion chips for the empty state (Block D): whoever opens NOW is in paralysis and cannot face a blank page.
// They are UI SUGGESTIONS (i18n chrome) that become the USER's activity on tap (title frozen in that language; it
// is NOT the registry's starterPool, which stays out). Tapping one saves and picks right away: "you just go".
const SUGGEST_KEYS = ["water", "stretch", "outside", "music", "breathe"] as const;

// Pool manager, embedded in the NOW tab (list / add / remove activities).
function PoolManager({ source, onClose }: { source: SourceWithItems; onClose: () => void }) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id);
  const deleteItem = useDeleteItem(source.id);
  const [draft, setDraft] = useState("");
  const items = source.items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);

  const submit = async () => {
    const title = draft.trim();
    if (!title || addItem.isPending) return;
    try {
      await addItem.mutateAsync({ title, kind: "activity" });
    } catch {
      return;
    }
    setDraft("");
  };

  return (
    <div className="now-manage">
      <div className="now-manage-head">
        <span className="now-manage-title" role="heading" aria-level={2}>
          {t("now.poolTitle")}
        </span>
        <button type="button" className="now-manage-close" onClick={onClose}>
          {t("now.manageDone")}
        </button>
      </div>
      <p className="now-manage-hint">{t("now.poolHint")}</p>
      <ul className="now-manage-list">
        {items.length === 0 && <li className="now-manage-empty">{t("now.poolEmpty")}</li>}
        {items.map((it) => (
          <li key={it.id} className="now-manage-item">
            <span className="now-manage-item-title">{it.title}</span>
            <ConfirmDelete
              triggerClassName="now-manage-del"
              label={t("now.remove")}
              onConfirm={() => deleteItem.mutate(it.id)}
            />
          </li>
        ))}
      </ul>
      <div className="now-manage-add">
        <input
          className="now-manage-input"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t("now.addActivity")}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
        <button
          type="button"
          className="now-manage-add-btn"
          disabled={!draft.trim() || addItem.isPending}
          onClick={() => void submit()}
        >
          {t("common.add")}
        </button>
      </div>
    </div>
  );
}

export function NowPage() {
  const { t } = useTranslation();
  const sources = useSources();
  const createSource = useCreateSource();
  const creating = useRef<Promise<string> | null>(null);
  const [managing, setManaging] = useState(false);

  const poolSource = (sources.data ?? []).find((s) => s.type === "picker" && !s.hidden) ?? null;
  // adds the tapped chip's activity to the pool (saved in the user's language, verbatim).
  const addSuggestion = useAddItem(poolSource?.id ?? "");

  // NOW's canonical pool (not shown in Areas; only here) is born on first use: opening the screen writes nothing to
  // the account.
  const ensurePool = (): Promise<string> => {
    if (poolSource) return Promise.resolve(poolSource.id);
    creating.current ??= createSource
      .mutateAsync({ type: "picker", title: t("now.poolTitle"), category_ids: [] })
      .then(({ source }) => source.id)
      .finally(() => {
        creating.current = null;
      });
    return creating.current;
  };
  const startManaging = () => {
    void ensurePool().then(
      () => setManaging(true),
      () => undefined,
    );
  };
  const addSuggestionTitle = (title: string) => {
    void ensurePool().then(
      (targetSourceId) => addSuggestion.mutate({ title, kind: "activity", targetSourceId }),
      () => undefined,
    );
  };

  const pool = useMemo<PoolItem[]>(() => {
    if (!poolSource) return [];
    const color = poolSource.color || `var(--cat-${(poolSource.position % 7) + 1})`;
    return poolSource.items.filter((it) => !it.hidden).map((it) => ({ id: it.id, title: it.title, color }));
  }, [poolSource]);

  const [current, setCurrent] = useState<PoolItem | null>(null);
  const [phase, setPhase] = useState<Phase>("drawn");
  const [drawKey, setDrawKey] = useState(0);

  // The ACCEPTED "in focus" activity did not survive a reload, exactly in the moment of crisis NOW exists to hold.
  // It persists per account (12h validity) and is restored.
  const { data: me } = useAuth();
  const focusKey = `eut:now:${me?.id ?? "anon"}`;

  // first pick when the pool arrives, restoring the saved "in focus" one if still valid
  useEffect(() => {
    if (!current && pool.length) {
      try {
        const raw = localStorage.getItem(focusKey);
        if (raw) {
          const { id, ts } = JSON.parse(raw) as { id: string; ts: number };
          const item = Date.now() - ts <= 12 * 3600_000 ? pool.find((p) => p.id === id) : undefined;
          if (item) {
            setCurrent(item);
            setPhase("accepted");
            return;
          }
          localStorage.removeItem(focusKey);
        }
      } catch {
        /* corrupted data → normal draw */
      }
      setCurrent(drawFrom(pool));
      setPhase("drawn");
    }
  }, [pool, current, focusKey]);

  // accepted → keep it; completed/redrawn → clear it
  useEffect(() => {
    try {
      if (phase === "accepted" && current)
        localStorage.setItem(focusKey, JSON.stringify({ id: current.id, ts: Date.now() }));
      else localStorage.removeItem(focusKey);
    } catch {
      /* no persistence, that's fine */
    }
  }, [phase, current, focusKey]);

  // if the picked activity left the pool (managed), re-pick or clear
  useEffect(() => {
    if (current && !pool.some((p) => p.id === current.id)) {
      // ...UNLESS the person already accepted this one: with revalidation on focus the pool changes on its own (I
      // edited on another device, my partner removed an item), and swapping the ACCEPTED activity would be the app
      // telling you to do something else in the middle of what you agreed to do. NOW exists to unblock someone who
      // is stuck: it quietly goes away and hands back the pick, never pushes a new task.
      if (phase === "accepted") {
        setCurrent(null);
        setPhase("drawn");
        return;
      }
      setCurrent(pool.length ? drawFrom(pool) : null);
      setPhase("drawn");
    }
  }, [pool, current, phase]);

  const reshuffle = () => {
    // The text changed in the same frame, with no sign that anything happened: you could click and think the button
    // failed. `drawKey` remounts the title and triggers a short fade (CSS, ~180ms, off under
    // prefers-reduced-motion). It is a perceptual breath, not suspense: no spinning roulette, attempt counter or
    // "almost!". NOW exists to unblock, not to hook.
    setDrawKey((n) => n + 1);
    setCurrent(drawFrom(pool, current?.id));
    setPhase("drawn");
  };

  const tColor = current?.color ?? "var(--accent)";

  // phase 2 of removing Edit (2026-07-25): managing the pool no longer SWAPS the whole page: the panel opens
  // inline, below the flow (disclosure), and the pick stays in view.
  return (
    <>
      <section className="eut-now" style={{ ["--t" as string]: tColor } as React.CSSProperties}>
        {/* screen rule §1: NOW is a portal (not a tab): needs an explicit back, the browser button doesn't count.
           Follows the .src-back pattern (arrow + destination label). */}
        <AppBackButton fallbackTo="/" className="now-back">
          <span className="now-back-arrow" aria-hidden="true">
            ←
          </span>
          {t("common.back")}
        </AppBackButton>

        {sources.isLoading ? null : !current ? (
          // EMPTY NOW (the normal case at the start): the title says what it is for and invites saving the first
          // activity, never a dry "nothing here" screen.
          <div className="now-content">
            <div className="now-eyebrow">{t("now.eyebrow")}</div>
            <h1 className="now-activity eut-type-section-title">{t("now.emptyTitle")}</h1>
            <p className="now-proposal">{t("now.proposal")}</p>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={startManaging} disabled={createSource.isPending}>
                {t("now.addFirst")}
              </button>
            </div>
            {/* tappable chips: an idea becomes an activity on tap, no blank page in a crisis */}
            <div className="now-suggest">
              <div className="now-chips">
                {SUGGEST_KEYS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="now-chip"
                    disabled={createSource.isPending || addSuggestion.isPending}
                    onClick={() => addSuggestionTitle(t(`now.suggest.${k}`))}
                  >
                    {t(`now.suggest.${k}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : phase === "drawn" ? (
          <div className="now-content">
            <div className="now-eyebrow">{t("now.eyebrow")}</div>
            <h1 key={drawKey} className="now-activity eut-type-section-title now-activity--fresh">
              {current.title}
            </h1>
            <p className="now-hint">{t("now.hintDrawn")}</p>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={() => setPhase("accepted")}>
                {t("now.accept")}
              </button>
              <button type="button" className="btn-ghost" onClick={reshuffle}>
                {t("now.reshuffle")}
              </button>
            </div>
          </div>
        ) : phase === "accepted" ? (
          <div className="now-content">
            <div className="now-check">✓</div>
            <div className="now-eyebrow calm">{t("now.focus")}</div>
            <h1 className="now-activity eut-type-section-title">{current.title}</h1>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={() => setPhase("done")}>
                {t("now.complete")}
              </button>
              <button type="button" className="btn-text" onClick={reshuffle}>
                {t("now.reshuffleAgain")}
              </button>
            </div>
          </div>
        ) : (
          <div className="now-content">
            <div className="now-eyebrow calm">{t("now.done")}</div>
            <h1 className="now-activity eut-type-section-title">{t("now.doneTitle")}</h1>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={reshuffle}>
                {t("now.next")}
              </button>
            </div>
          </div>
        )}

        {!sources.isLoading && current && !managing && (
          <button type="button" className="now-manage-link" onClick={() => setManaging(true)}>
            <svg className="now-manage-icon" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3 5h14M3 10h14M3 15h14" />
              <circle cx="7" cy="5" r="1.5" />
              <circle cx="13" cy="10" r="1.5" />
              <circle cx="8" cy="15" r="1.5" />
            </svg>
            {t("now.manage")}
          </button>
        )}
        {managing && poolSource && (
          <div className="now-manage-inline">
            <PoolManager source={poolSource} onClose={() => setManaging(false)} />
          </div>
        )}
      </section>
    </>
  );
}
