import "@/components/DoneItem.css";
// src/features/today/TodayCard.tsx — os cards do Today.
//   RhythmHero  → o coração: um card por PERÍODO (manhã/tarde/noite), cada um com seu TOM,
//                 sem horário, com "+ adicionar" por período (ARCHITECTURE §6).
//   SourceCard  → "no restante do dia": as demais fontes, lista plana com check na cor da fonte.
// O riscável é por atributo (.eut-item[data-done]); o "done" vem das chaves do servidor.

import { displaySourceTitle } from "@/lib/sourceTitle";
import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import todayStyles from "./today.module.css";
import type { SourceItem } from "@shared/types";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { MOMENTS, type Moment, type TodayLine } from "@shared/engines";
import { workoutForDate, workoutMode, sessionEntries, sourceModality } from "@shared/workout";
import { shoppingLineTotal, shoppingTotal } from "@shared/shopping";
import { revOf, SPACED_OFFSETS } from "@shared/planner";
import { formatMoney } from "@/lib/money";
import { formatClockRange } from "@/lib/temporal";
import { useAccountTimeZone } from "@/lib/accountTimeZone";
import { useAccountTemporal } from "@/lib/useTemporal";
import { useAuth } from "@/lib/auth";
import { isoDate } from "@shared/occurrence";
import { useConcludeSession } from "@/features/workout/useConcludeSession";
import { timetableForDate } from "@shared/plannerConfig";
import { sourceKey } from "@shared/keys";
import type { SourceWithItems } from "@/lib/sources";
import { useAddItem, useSetSourceToday, useUpdateItem } from "@/lib/sources";
import { useToday } from "@/lib/useToday";
import { isoDay } from "@/lib/dates";
import { useCalendarAgenda } from "@/lib/agenda";
import { useDoneKeys } from "@/lib/completion";
import { useTodayCollapsed } from "@/lib/todayCollapsed";
import { useTodayPins } from "@/lib/todayPins";
import { DoneItem } from "@/components/DoneItem";
import { SwipeRow } from "@/components/SwipeRow";
import { QuickAdd } from "@/components/QuickAdd";
import { SourceIcon } from "@/components/SourceIcon";
import { PeopleGlyph } from "@/components/PeopleGlyph";
import "@/features/source/share.css";

interface SharedProps {
  isDone: (key: string) => boolean;
  onToggle: (key: string, next: boolean) => void;
}

/** Cabeçalho de card de fonte: ícone de linha + título em caixa natural.
    A régua abaixo já leva a COR da fonte; repetir um ponto colorido deixava o cabeçalho
    com a gramática genérica ponto + ícone + versalete. */
/** O gesto de recolher, quando existe. Ver src/lib/todayCollapsed.ts pro porquê do "nunca sozinho". */
interface Fold {
  collapsed: boolean;
  onToggle: () => void;
}

function CardHead({
  source,
  color,
  fold,
  fixed,
  title,
}: {
  source: SourceWithItems;
  color: string;
  fold?: Fold;
  fixed?: boolean;
  title?: string;
}) {
  const { t } = useTranslation();
  const pins = useTodayPins();
  const pinned = pins.isPinned(source.id);
  const setToday = useSetSourceToday();
  return (
    <>
      <div className="eut-source-head">
        <span className="eut-source-icon" style={{ color }} aria-hidden="true">
          <SourceIcon type={source.type} size={16} />
        </span>
        <span className="eut-source-title" role="heading" aria-level={3}>
          {title || displaySourceTitle(source, t)}
        </span>
        {source.shared_role && (
          <span className="eut-shared-mark" title={t("share.sharedMark")} role="img" aria-label={t("share.sharedMark")}>
            <PeopleGlyph size={12} />
          </span>
        )}
        {/* Card fora da grade (Avulsas): arrastar e fixar não teriam efeito. */}
        {!fixed && (
          <span className="eut-card-order-controls">
            <button
              type="button"
              className="eut-card-drag"
              data-drag-handle
              aria-label={t("today.reorderCard", { name: displaySourceTitle(source, t) })}
              title={t("today.reorderCard", { name: displaySourceTitle(source, t) })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="5" cy="4" r="1" />
                <circle cx="11" cy="4" r="1" />
                <circle cx="5" cy="8" r="1" />
                <circle cx="11" cy="8" r="1" />
                <circle cx="5" cy="12" r="1" />
                <circle cx="11" cy="12" r="1" />
              </svg>
            </button>
            <button
              type="button"
              className="eut-card-pin"
              data-active={pinned ? "1" : "0"}
              aria-pressed={pinned}
              aria-label={t(pinned ? "source.pinOnHint" : "source.pinOffHint")}
              title={t(pinned ? "source.pinOnHint" : "source.pinOffHint")}
              onClick={() => pins.toggle(source.id)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 2.5h6l-1 4 2 2v1H4v-1l2-2zM8 9.5v4" />
              </svg>
            </button>
            {/* Sai do Hoje (por pessoa) e vai para "Ocultados", no fim do Hoje, de onde volta. */}
            <button
              type="button"
              className="eut-card-pin eut-card-hide"
              aria-label={t("today.hideCard", { name: displaySourceTitle(source, t) })}
              title={t("today.hideCard", { name: displaySourceTitle(source, t) })}
              disabled={setToday.isPending}
              onClick={() => setToday.mutate({ id: source.id, show: false })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z" />
                <circle cx="8" cy="8" r="1.6" />
                <path d="M3 13 13 3" />
              </svg>
            </button>
          </span>
        )}
        {/* Só aparece com o card inteiro feito, e só porque a pessoa clica. Texto (não ícone-só)
            porque o gesto é raro e precisa se explicar; visível no toque, nunca só no hover. */}
        {fold && (
          <button type="button" className="eut-card-fold" aria-expanded={!fold.collapsed} onClick={fold.onToggle}>
            {fold.collapsed ? t("today.unfold") : t("today.fold")}
          </button>
        )}
      </div>
      {/* ETAPA 4: o filete vira a borda de cima do painel (today.module.css cuida da posição/altura);
          aqui só entra a cor real da fonte, sem a mistura diluída que servia à régua antiga. */}
      <span className="eut-source-divider" style={{ "--cat-color": color } as CSSProperties} />
    </>
  );
}

/**
 * O recolher de UM card: só é oferecido com tudo feito, e o estado guardado só vale enquanto
 * continuar assim. Se algo volta a ficar aberto (desmarcou, entrou linha nova), o card reabre
 * sozinho — recolhido nunca esconde trabalho que ainda espera. Ver src/lib/todayCollapsed.ts.
 */
function useFold(sourceId: string, allDone: boolean): { collapsed: boolean; fold?: Fold } {
  const { isCollapsed, toggle } = useTodayCollapsed();
  const onToggle = useCallback(() => toggle(sourceId), [toggle, sourceId]);
  if (!allDone) return { collapsed: false };
  return { collapsed: isCollapsed(sourceId), fold: { collapsed: isCollapsed(sourceId), onToggle } };
}

/** Período → tom (DESIGN_HOOKS / referência Today): manhã=tranquilo, tarde=foco, noite=leve. */
const TONE_BY_MOMENT: Record<Moment, string> = {
  manha: "tranquilo",
  tarde: "foco",
  noite: "leve",
};

/** Cor da fonte: a do usuário (--cat-color) ou um fallback da paleta sugerida por posição. */
export function sourceColor(source: SourceWithItems): string {
  return source.color || `var(--cat-${(source.position % 7) + 1})`;
}

// ASSENTO PERMANENTE (D4) — evolução do refino 1a. A intenção segue: fonte sem nada hoje NÃO some
// (some ensinava "essa fonte não existe" — o bug do dia parcial). Mas o ASSENTO deixou de ser um
// card oco: virou uma LINHA na seção "Livre hoje" (ver LivreHoje/FreeRow acima), calma e clicável.
// FREE_KEY dá o status curto por tipo (só onde fala algo; list/cycle/planner ficam só com o nome).
const FREE_KEY: Partial<Record<SourceWithItems["type"], string>> = {
  tasks: "today.free.tasks",
  calendar: "today.free.calendar",
  reading_list: "today.free.reading",
  workout: "today.free.workout",
  shopping: "today.free.shopping",
  timetable: "today.free.timetable",
};

// ---------------------------------------------------------------------------
// LIVRE HOJE (refino 1a · híbrido — decisão unânime das 6 personas). Fonte sem nada hoje NÃO vira
// card oco: vira uma LINHA calma (ponto na cor + nome + status curto quando fala algo), agrupada
// numa só seção. A LINHA INTEIRA é a porta (abre a fonte) com ↗ visível — nunca só-no-hover, pra
// a pessoa abrir dali sem fuçar em Áreas (medo do dono + guardrail: a ação não some no toque).
// ---------------------------------------------------------------------------
export function LivreHoje({ sources, agendaDoor }: { sources: SourceWithItems[]; agendaDoor?: boolean }) {
  const { t } = useTranslation();
  if (sources.length === 0 && !agendaDoor) return null;
  return (
    <section className="eut-livre">
      <div className="eut-livre-head">
        <span className="eut-livre-eyebrow" role="heading" aria-level={2}>
          {t("today.livreHoje")}
        </span>
        <span className="eut-livre-rule" />
      </div>
      <div className="eut-livre-rows">
        {[...sources]
          .sort((a, b) => a.position - b.position)
          .map((s) => (
            <FreeRow key={s.id} source={s} />
          ))}
        {/* Teste geral 2026-07: a Agenda tem que aparecer DESDE O INÍCIO — antes, a fonte calendar
            só nascia ao abrir a aba, e o Hoje ficava sem a porta. Sem fonte ainda, esta linha
            leva à aba (que cria o singleton na 1ª visita). */}
        {agendaDoor && (
          <Link to="/calendar" className="eut-free-row">
            <span className="eut-free-dot" style={{ background: "var(--accent)" }} aria-hidden="true" />
            <span className="eut-free-name">{t("calendar.defaultTitle")}</span>
            <span className="eut-free-status">· {t("today.free.calendar")}</span>
            <span className="eut-free-go" aria-hidden="true">
              ↗
            </span>
          </Link>
        )}
      </div>
    </section>
  );
}

function FreeRow({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const color = sourceColor(source);
  const statusKey = FREE_KEY[source.type]; // undefined p/ list/cycle/planner → só o nome (o header já diz "livre")
  const inner = (
    <>
      <span className="eut-free-dot" style={{ background: color }} aria-hidden="true" />
      <span className="eut-free-name">
        {source.type === "reading_list" ? t("reading.title") : displaySourceTitle(source, t)}
      </span>
      {statusKey && <span className="eut-free-status">· {t(statusKey)}</span>}
      <span className="eut-free-go" aria-hidden="true">
        ↗
      </span>
    </>
  );
  if (source.type === "reading_list")
    return (
      <Link to="/reading" className="eut-free-row">
        {inner}
      </Link>
    );
  return source.type === "calendar" ? (
    <Link to="/calendar" className="eut-free-row">
      {inner}
    </Link>
  ) : (
    <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-free-row">
      {inner}
    </Link>
  );
}

// ---------------------------------------------------------------------------
// RITMO (herói)
// ---------------------------------------------------------------------------
export function RhythmHero({
  source,
  lines,
  isDone,
  onToggle,
  nowMoment,
}: SharedProps & { source: SourceWithItems; lines: TodayLine[]; nowMoment?: Moment | null }) {
  const { t } = useTranslation();
  const noPeriod = lines.filter((l) => !l.moment);

  // Sem quick-add nos cards: adicionar aqui gravaria CONFIGURAÇÃO semanal sem a pessoa
  // perceber (decisão do autor 2026-07-02). Estruturar o ritmo é na página dele → link abaixo.
  // Momento que JÁ PASSOU recua de leve (nunca reordena, nunca vermelho — o dia flui).
  return (
    <div className="eut-rhythm-block">
      {/* cabeçalho do bloco: identidade + a porta pra estruturar, na mesma linha, régua abaixo
        (rework 2026-09-01 — a porta morava solta no rodapé; agora fecha o cabeçalho, como o
        resto das seções da página). */}
      <div className="eut-rhythm-id">
        <span className="eut-rhythm-id-icon" style={{ color: sourceColor(source) }} aria-hidden="true">
          <SourceIcon type="rhythm" size={13} />
        </span>
        <span className="eut-rhythm-id-name" role="heading" aria-level={2}>
          {displaySourceTitle(source, t)}
        </span>
        <Link
          to="/source/$sourceId"
          params={{ sourceId: source.id }}
          className="eut-rhythm-open-link"
          aria-label={t("today.openRhythm")}
        >
          {t("today.openRhythm")} <span aria-hidden="true">→</span>
        </Link>
      </div>
      <div className="eut-rhythm-grid">
        {MOMENTS.map((m) => {
          const tone = TONE_BY_MOMENT[m];
          const items = lines.filter((l) => l.moment === m);
          const isNow = m === nowMoment;
          const isPast = nowMoment != null && MOMENTS.indexOf(m) < MOMENTS.indexOf(nowMoment);
          // momento completo "assenta": um ✓ quieto no rótulo — informação, nunca fanfarra
          const settled = items.length > 0 && items.every((l) => isDone(l.source_key));
          return (
            <article
              key={m}
              className="eut-rhythm-card"
              data-current={isNow ? "1" : "0"}
              data-past={isPast ? "1" : "0"}
              style={{ "--now-tone": `var(--tone-${tone})` } as CSSProperties}
            >
              <div className="eut-rhythm-head">
                <span
                  className="eut-rhythm-period"
                  role="heading"
                  aria-level={3}
                  style={{ "--pcol": `var(--tone-${tone})` } as CSSProperties}
                >
                  {t(`today.period.${m}`)}
                </span>
                {settled && (
                  <span className="eut-rhythm-settled" aria-hidden="true" style={{ color: `var(--tone-${tone})` }}>
                    ✓
                  </span>
                )}
                {isNow && <span className="eut-rhythm-now">· {t("today.nowTag")}</span>}
              </div>
              {items.length === 0 ? (
                // Período sem nada hoje: a moldura ficava com o rótulo boiando e mais nada — o
                // elemento mais visível da tela com o pior acabamento, justo nos dias parciais,
                // que são o caso comum. Uma linha quieta fecha o card sem cobrar nada.
                <p className="eut-rhythm-empty">{t("today.rhythmEmptyPeriod")}</p>
              ) : (
                items.map((line) => (
                  <RhythmItem
                    key={line.source_key}
                    line={line}
                    tone={tone}
                    done={isDone(line.source_key)}
                    onToggle={() => onToggle(line.source_key, !isDone(line.source_key))}
                  />
                ))
              )}
            </article>
          );
        })}

        {noPeriod.length > 0 ? (
          // 4ª moldura fecha o acorde do dia (v4 R1): --tone-livre, nunca mais a cara
          // de "desligada". Copy segue "Sem período" até o autor decidir "O dia todo".
          <article className="eut-rhythm-card">
            <div className="eut-rhythm-head">
              <span
                className="eut-rhythm-period"
                role="heading"
                aria-level={3}
                style={{ "--pcol": "var(--tone-livre)" } as CSSProperties}
              >
                {t("today.period.none")}
              </span>
            </div>
            {noPeriod.map((line) => (
              <RhythmItem
                key={line.source_key}
                line={line}
                tone="livre"
                done={isDone(line.source_key)}
                onToggle={() => onToggle(line.source_key, !isDone(line.source_key))}
              />
            ))}
          </article>
        ) : null}
      </div>
    </div>
  );
}

export function RhythmItem({
  line,
  tone,
  done,
  onToggle,
}: {
  line: TodayLine;
  tone: string | null; // null = sem período (cor neutra)
  done: boolean;
  onToggle: () => void;
}) {
  const accent = tone ? `var(--tone-${tone})` : "var(--accent)";
  // PR1 (handoff refino): o item do ritmo vira LINHA única — nome + hora na mesma baseline,
  // check à direita. A régua por item saiu (o tom já vive na borda/fundo do card do período).
  return (
    <label className="eut-rhythm-item eut-item" data-done={done ? "1" : "0"}>
      <input type="checkbox" className="eut-check-input" checked={done} onChange={onToggle} />
      <span className="eut-rhythm-task">
        {line.title}
        {line.time ? <span className="eut-rhythm-time">{line.time}</span> : null}
      </span>
      <span className="eut-check eut-check--lg" aria-hidden="true" style={{ color: accent }}>
        <span className="eut-mark">✓</span>
      </span>
    </label>
  );
}

// ---------------------------------------------------------------------------
// FONTE (no restante do dia)
// ---------------------------------------------------------------------------
export function SourceCard({
  source,
  lines,
  isDone,
  onToggle,
  onFree,
}: SharedProps & { source: SourceWithItems; lines: TodayLine[]; onFree?: (id: string, free: boolean) => void }) {
  // Estudos (planner) tem card próprio: as aulas e os itens de hoje, com o sussurro da revisão
  // (disciplina · d+N). Delega ANTES de qualquer hook deste card.
  if (source.type === "planner") {
    return <StudyTodayCard source={source} lines={lines} isDone={isDone} onToggle={onToggle} onFree={onFree} />;
  }
  const { t, i18n } = useTranslation();
  const add = useAddItem(source.id);
  const color = sourceColor(source);
  const today = useToday();
  const timetableToday = timetableForDate(source.config, today);
  const temporal = useAccountTemporal();
  // Quick-add só onde um item "solto" APARECE de fato: list (reset diário) e rhythm (cai no
  // "sem período"). Em cycle/planner, item sem dow/data não aparece em lugar NENHUM (buraco
  // negro de dado) → o card leva pra página da fonte, onde a criação pede os campos certos.
  const canQuickAdd = source.type === "list" || source.type === "rhythm";
  // Avulsas do dia: o card fica no Hoje mesmo vazio, e cada item vale só para hoje.
  const scratch = source.type === "list" && source.config.daily_scratch === true;

  // Livre hoje (D4 preservado — a fonte NÃO some, migra pra lista "Livre hoje"): reporta e sai daqui.
  const nothingToday = !scratch && lines.length === 0 && timetableToday.length === 0;
  useEffect(() => {
    onFree?.(source.id, nothingToday);
  }, [nothingToday, source.id, onFree]);
  const { collapsed, fold } = useFold(
    source.id,
    timetableToday.length === 0 && lines.length > 0 && lines.every((l) => isDone(l.source_key)),
  );
  if (nothingToday) return null;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} fixed={scratch} />
      {!collapsed && timetableToday.length > 0 && (
        <ul className="eut-study-classes">
          {timetableToday.map((slot) => (
            <li key={slot.id} className="eut-study-class" style={{ "--d": color } as CSSProperties}>
              <span className="eut-study-class-time">
                {formatClockRange(slot.start, slot.end, i18n.language, temporal)}
              </span>
              <span className="eut-study-class-body">
                <span className="eut-study-class-name">{slot.label}</span>
                {slot.detail && <span className="eut-study-class-room">{slot.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!collapsed &&
        lines.map((line) => (
          <SwipeRow
            key={line.source_key}
            right={{
              label: t(isDone(line.source_key) ? "today.swipeUndo" : "today.swipeDone"),
              onTrigger: () => onToggle(line.source_key, !isDone(line.source_key)),
            }}
          >
            <DoneItem
              title={line.title}
              done={isDone(line.source_key)}
              onToggle={() => onToggle(line.source_key, !isDone(line.source_key))}
              color={color}
            />
          </SwipeRow>
        ))}
      {!collapsed &&
        (canQuickAdd ? (
          <QuickAdd
            placeholder={t(scratch ? "today.scratch.add" : "today.addTask")}
            pending={add.isPending}
            onAdd={(title) =>
              add.mutateAsync({ title, kind: "task", ...(scratch ? { payload: { day: isoDate(today) } } : {}) })
            }
          />
        ) : (
          <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
            {t("today.open")}
          </Link>
        ))}
    </article>
  );
}

// ---------------------------------------------------------------------------
// ESTUDOS (planner) — as aulas e os itens de HOJE, só do período em vigor. A revisão carrega um
// sussurro calmo: disciplina · d+N (FE3). O que passou fica em "Ficou para trás", uma vez só, e as
// revisões mais antigas em "Para retomar", na página. Chave por (data, item), a MESMA da página do
// Estudos, então marcar aqui ou lá bate na mesma linha (CONTRACTS §1–2).
// ---------------------------------------------------------------------------
interface PlannerDiscipline {
  key: string;
  label: string;
  color: string;
}

export function StudyTodayCard({
  source,
  lines,
  isDone,
  onToggle,
  onFree,
}: SharedProps & { source: SourceWithItems; lines: TodayLine[]; onFree?: (id: string, free: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const color = sourceColor(source);
  const today = useToday();

  const disciplines: PlannerDiscipline[] = Array.isArray(source.config.disciplines)
    ? (source.config.disciplines as PlannerDiscipline[])
    : [];
  const discLabel = (k: unknown): string => disciplines.find((d) => d.key === k)?.label ?? "";
  const itemById = new Map(source.items.map((it) => [it.id, it]));

  // GRADE DA SEMANA — as aulas de hoje, no topo do card. São INFORMAÇÃO, não item marcável:
  // aula não se "conclui", e um check por aula viraria controle de presença — placar. Por isso
  // não têm chave de conclusão nem entram em `lines`.
  const classesToday = timetableForDate(source.config, today);

  // livre hoje (nada hoje E nenhuma aula): reporta e migra pra lista "Livre hoje".
  const nothingToday = lines.length === 0 && classesToday.length === 0;
  useEffect(() => {
    onFree?.(source.id, nothingToday);
  }, [nothingToday, source.id, onFree]);
  if (nothingToday) return null;

  return (
    <article className="eut-source-card eut-study-card">
      <CardHead source={source} color={color} />
      {classesToday.length > 0 && (
        <ul className="eut-study-classes">
          {classesToday.map((c) => {
            const discipline = disciplines.find((d) => d.key === c.discipline);
            return (
              <li key={c.id} className="eut-study-class" style={{ "--d": discipline?.color ?? color } as CSSProperties}>
                <span className="eut-study-class-time">
                  {formatClockRange(c.start, c.end, i18n.language, temporal)}
                </span>
                <span className="eut-study-class-body">
                  <span className="eut-study-class-name">
                    {discipline?.label || c.label || t("source.planner.classesLabel")}
                  </span>
                  {c.detail && <span className="eut-study-class-room">{c.detail}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {lines.map((line) => {
        const key = line.source_key;
        const done = isDone(key);
        const it = itemById.get(line.item_id);
        const rev = it ? revOf(it) : null;
        // FE3: a revisão carrega o contexto metacognitivo (disciplina · d+N). Item comum de hoje: só o título.
        let whisper = "";
        if (it && rev) {
          const bits: string[] = [];
          const disc = discLabel(it.payload.discipline);
          if (disc) bits.push(disc);
          const offset = SPACED_OFFSETS[rev.i];
          if (offset) bits.push(t("source.planner.reviewOffset", { count: offset }));
          whisper = bits.join(" · ");
        }
        return (
          <label key={line.item_id} className="eut-study-line eut-item" data-done={done ? "1" : "0"}>
            <input type="checkbox" className="eut-check-input" checked={done} onChange={() => onToggle(key, !done)} />
            <span className="eut-check" aria-hidden="true" style={{ color }}>
              <span className="eut-mark">✓</span>
            </span>
            <span className="eut-study-body">
              <span className="eut-study-name">{line.title}</span>
              {whisper && <span className="eut-study-whisper">{whisper}</span>}
            </span>
          </label>
        );
      })}
      <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
        {t("today.open")}
      </Link>
    </article>
  );
}

// ---------------------------------------------------------------------------
// TAREFAS (board) — abertas de hoje, calmo, com atalho pro quadro.
// Feita NÃO evapora no toque: fica riscada até sair da tela (só escondemos as que
// JÁ estavam feitas quando a tela abriu). O "→" leva ao board, onde mora o editor.
// ---------------------------------------------------------------------------
const TASKS_TODAY_CAP = 6;

/** Agrupa as linhas pela seção do quadro, na ordem em que aparecem. Uma seção só: sem cabeçalho. */
/** As abas do quadro que têm algo nas linhas de hoje, na ordem em que aparecem. O Hoje usa isto
 *  para dar um cartão a cada aba quando há mais de uma (TodayPage). */
export function taskSectionsToday(
  source: SourceWithItems,
  lines: TodayLine[],
): { id: string; label: string; lines: TodayLine[] }[] {
  return groupBySection(lines, source, new Map(source.items.map((item) => [item.id, item])));
}

function groupBySection(lines: TodayLine[], source: SourceWithItems, itemById: Map<string, SourceItem>) {
  const labels = new Map(
    (Array.isArray(source.config.sections) ? source.config.sections : [])
      .filter(
        (entry): entry is { id: string; label: string } =>
          !!entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string",
      )
      .map((entry) => [entry.id, typeof entry.label === "string" ? entry.label : ""]),
  );
  const groups: { id: string; label: string; lines: TodayLine[] }[] = [];
  for (const line of lines) {
    const id = String(itemById.get(line.item_id)?.payload.section ?? "");
    let group = groups.find((entry) => entry.id === id);
    if (!group) {
      group = { id, label: labels.get(id) ?? "", lines: [] };
      groups.push(group);
    }
    group.lines.push(line);
  }
  if (groups.length < 2) return groups.map((group) => ({ ...group, label: "" }));
  return groups;
}

export function TasksTodayCard({
  source,
  lines,
  ready,
  isPrimary,
  section,
  isDone,
  onToggle,
  onFree,
}: SharedProps & {
  source: SourceWithItems;
  lines: TodayLine[];
  ready: boolean;
  /** Este card É o quadro que a aba /tasks abre? Quem decide é o Hoje (TodayPage), que enxerga
   *  a rotina ativa. Falso = quadro compartilhado ou de outra rotina: o link vai pra fonte. */
  isPrimary: boolean;
  /** Cartão de UMA aba do quadro: o título é o nome da aba e a dobra é própria. */
  section?: { id: string; label: string };
  onFree?: (id: string, free: boolean) => void;
}) {
  const { t } = useTranslation();
  const color = sourceColor(source);
  const cardId = section ? `${source.id}:${section.id}` : source.id;
  const addItem = useAddItem(source.id);
  const updateItem = useUpdateItem(source.id);
  // Arrastar para a esquerda leva a tarefa para a lixeira do quadro (restaurável em Tarefas).
  // No lugar dela fica um "Desfazer" até o card remontar.
  const [trashed, setTrashed] = useState<{ itemId: string; title: string; payload: Record<string, unknown> } | null>(
    null,
  );

  // Concluída some do Hoje. Só fica no lugar, riscada, a que a pessoa acabou de marcar AQUI, e só
  // até o dia virar. Antes era uma foto das concluídas na montagem: com o app aberto de um dia pro
  // outro (ou com a réplica local chegando depois da foto) as riscadas ficavam lá pra sempre.
  const day = isoDay(useToday());
  const justDone = useRef<{ day: string; keys: Set<string> }>({ day, keys: new Set() });
  if (justDone.current.day !== day) justDone.current = { day, keys: new Set() };
  const kept = justDone.current.keys;
  const toggleHere = (key: string, next: boolean) => {
    if (next) kept.add(key);
    else kept.delete(key);
    onToggle(key, next);
  };

  // A ordem vem PRONTA do motor (shared/engines · caso `tasks`): tarefa com data de hoje/de antes
  // na frente, depois as sem data na ordem do quadro. Substituiu o sort por "urgente" (T2,
  // 2026-07-18), que era o tom — uma palavra descritiva — fazendo as vezes de prioridade: o que
  // decide a frente da fila é um FATO (o dia que a pessoa marcou), não um humor.
  // Escolha do que entra no Hoje: com alguma tarefa fixada, ficam só as fixadas e as com data.
  const itemById = new Map(source.items.map((item) => [item.id, item]));
  const anyPinned = source.items.some(
    (item) => item.payload.today === true && (item.payload.state ?? "active") === "active",
  );
  const chosen = anyPinned
    ? lines.filter((l) => {
        const p = itemById.get(l.item_id)?.payload;
        return p?.today === true || typeof p?.date === "string";
      })
    : lines;
  const visible = chosen.filter((l) => !isDone(l.source_key) || kept.has(l.source_key));
  const open = visible.filter((l) => !isDone(l.source_key));
  // Livre hoje (nada aberto): reporta quando os dados carregaram e migra pra lista "Livre hoje".
  useEffect(() => {
    if (ready) onFree?.(cardId, visible.length === 0);
  }, [ready, visible.length, cardId, onFree]);
  const { collapsed, fold } = useFold(cardId, visible.length > 0 && open.length === 0);
  if (visible.length === 0 && !trashed) return null;

  // o cap vale pras ABERTAS; a recém-riscada permanece no lugar
  let openShown = 0;
  const shown = visible.filter((l) => {
    if (isDone(l.source_key)) return true;
    openShown += 1;
    return openShown <= TASKS_TODAY_CAP;
  });
  const extra = open.length - Math.min(open.length, TASKS_TODAY_CAP);

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} title={section?.label} />
      {!collapsed &&
        groupBySection(shown, source, itemById).map((group) => (
          <Fragment key={group.id}>
            {group.label && <p className={todayStyles.taskSection}>{group.label}</p>}
            {group.lines.map((line) => (
              <SwipeRow
                key={line.source_key}
                right={{
                  label: t(isDone(line.source_key) ? "today.swipeUndo" : "today.swipeDone"),
                  onTrigger: () => toggleHere(line.source_key, !isDone(line.source_key)),
                }}
                left={{
                  label: t("today.swipeTrash"),
                  tone: "trash",
                  onTrigger: () => {
                    const item = itemById.get(line.item_id);
                    if (!item) return;
                    setTrashed({ itemId: item.id, title: line.title, payload: item.payload });
                    updateItem.mutate({ itemId: item.id, payload: { ...item.payload, state: "trashed" } });
                  },
                }}
              >
                {itemById.get(line.item_id)?.payload.today === true ? (
                  <div className={todayStyles.pinnedLine}>
                    <DoneItem
                      title={line.title}
                      done={isDone(line.source_key)}
                      onToggle={() => toggleHere(line.source_key, !isDone(line.source_key))}
                      color={color}
                    />
                    <span className={todayStyles.pinnedMark}>{t("today.pinned")}</span>
                    <button
                      type="button"
                      className={todayStyles.unpin}
                      aria-label={`${t("tasks.todayUnpin")} · ${line.title}`}
                      onClick={() => {
                        const item = itemById.get(line.item_id);
                        if (item) updateItem.mutate({ itemId: item.id, payload: { ...item.payload, today: false } });
                      }}
                    >
                      {t("today.unpin")}
                    </button>
                  </div>
                ) : (
                  <DoneItem
                    title={line.title}
                    done={isDone(line.source_key)}
                    onToggle={() => toggleHere(line.source_key, !isDone(line.source_key))}
                    color={color}
                  />
                )}
              </SwipeRow>
            ))}
          </Fragment>
        ))}
      {!collapsed && trashed && (
        <p className={todayStyles.trashed} role="status">
          <span>{t("today.swipeTrashed")}</span>
          <button
            type="button"
            onClick={() => {
              updateItem.mutate({ itemId: trashed.itemId, payload: trashed.payload });
              setTrashed(null);
            }}
          >
            {t("today.swipeUndo")}
          </button>
        </p>
      )}
      {/* T3 (GTD): capturar sem fricção — a tarefa nasce aqui e mora no quadro */}
      {!collapsed && (
        <QuickAdd
          placeholder={t("tasks.titlePlaceholder")}
          pending={addItem.isPending}
          onAdd={(title) => addItem.mutateAsync({ title, kind: "task", payload: { state: "active" } })}
        />
      )}
      {/* o quadro tem lar próprio (/tasks) — a rota genérica era chrome sem o board (GTD, análise
          2026-07-18). Mas /tasks abre UM quadro só: o próprio, da rotina ativa. Quando este card
          não é esse (compartilhado comigo, ou de outra rotina), o link tem que ir à fonte, senão
          leva pra um quadro sem a tarefa que a pessoa acabou de escrever aqui. */}
      {!collapsed &&
        (isPrimary ? (
          <Link to="/tasks" className="eut-card-link eut-pill-quiet">
            {extra > 0 ? t("today.tasksMore", { count: extra }) : t("today.toBoard")}
          </Link>
        ) : (
          <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
            {extra > 0 ? t("today.tasksMore", { count: extra }) : t("today.toBoard")}
          </Link>
        ))}
    </article>
  );
}

// ---------------------------------------------------------------------------
// ACADEMIA / TREINOS — o "próximo" da rotação (ou o treino fixo do dia).
// Lê todas as done-keys p/ derivar o ponteiro da sequência (shared/workout.ts). No modo fixo,
// renderiza null nos dias sem treino (descanso) — não polui o Today.
// ---------------------------------------------------------------------------
export function WorkoutTodayCard({
  source,
  date,
  onFree,
}: SharedProps & { source: SourceWithItems; date: Date; onFree?: (id: string, free: boolean) => void }) {
  const { t } = useTranslation();
  const color = sourceColor(source);
  const { data: doneKeys } = useDoneKeys("");

  const lines = workoutForDate(source, source.items, doneKeys ?? new Set(), date);
  // Conclusão única: o Hoje conclui pelo mesmo caminho da página do treino (marca + ficha executada).
  const concludeSession = useConcludeSession(source.id);
  // Livre hoje (descanso): reporta quando as marcas carregaram e migra pra lista "Livre hoje".
  useEffect(() => {
    if (doneKeys) onFree?.(source.id, lines.length === 0);
  }, [doneKeys, lines.length, source.id, onFree]);
  const { collapsed, fold } = useFold(source.id, lines.length > 0 && lines.every((ln) => ln.done));
  if (lines.length === 0) return null;

  // Concluído, o card diz que o treino de hoje está feito, em vez de "Próximo treino" riscado (#90 C4).
  const caption = lines.every((ln) => ln.done)
    ? t("workout.doneToday")
    : workoutMode(source) === "sequence"
      ? t("workout.next")
      : t("workout.todayLabel");
  // N6 (análise 2026-07-18): sessão sem título virava só a letra — o fallback é a modalidade,
  // e os exercícios da sessão aparecem como sussurro (conteúdo real dentro do card, regra do Hoje).
  const modalityKey: Record<string, string> = {
    gym: "workout.setup.modalityGym",
    running: "workout.setup.modalityRunning",
    swimming: "workout.setup.modalitySwimming",
    cycling: "workout.setup.modalityCycling",
    team: "workout.setup.modalityTeam",
    other: "workout.setup.modalityOther",
  };
  const modalityName = t(modalityKey[sourceModality(source)] ?? "workout.setup.modalityOther");
  // "Natação" no título do card e de novo na linha repetia o nome: aí a linha usa a letra da sessão.
  const fallbackFor = (letter: string) =>
    modalityName.trim().toLocaleLowerCase() === source.title.trim().toLocaleLowerCase()
      ? t("workout.sessionFallback", { letter })
      : modalityName;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} />
      {!collapsed && <span className="eut-card-cap">{caption}</span>}
      {!collapsed &&
        lines.map((ln) => {
          const focus = typeof ln.item.payload.focus === "string" ? ln.item.payload.focus : "";
          const entries = sessionEntries(ln.item);
          const exNames = entries.slice(0, 3).map((e) => e.name);
          const exExtra = entries.length - exNames.length;
          return (
            <label key={ln.source_key} className="eut-workout-line eut-item" data-done={ln.done ? "1" : "0"}>
              <input
                type="checkbox"
                className="eut-check-input"
                checked={ln.done}
                onChange={() => concludeSession.conclude(ln.item.id, entries, isoDate(date), !ln.done)}
              />
              <span className="eut-workout-letter" style={{ borderColor: color, color }}>
                {ln.letter}
              </span>
              <span className="eut-workout-body">
                <span className="eut-workout-name">{ln.item.title.trim() || fallbackFor(ln.letter)}</span>
                {focus && <span className="eut-workout-focus">{focus}</span>}
                {exNames.length > 0 && (
                  <span className="eut-workout-ex">
                    {exNames.join(" · ")}
                    {exExtra > 0 ? ` +${exExtra}` : ""}
                  </span>
                )}
              </span>
              <span className="eut-check" aria-hidden="true" style={{ color }}>
                <span className="eut-mark">✓</span>
              </span>
            </label>
          );
        })}
      {!collapsed && (
        <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
          {t("workout.open")}
        </Link>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// COMPRAS — espelho da lista persistente: itens marcáveis ("no carrinho") + a soma.
// Chave identity (mesma da página-fonte); marcar aqui é a mesma marca de lá (CONTRACTS §1–2).
// Renderiza null quando a lista está vazia (esvaziou → some do Hoje; não polui).
// ---------------------------------------------------------------------------
const SHOPPING_TODAY_CAP = 5;

export function ShoppingTodayCard({
  source,
  isDone,
  onToggle,
  onFree,
}: SharedProps & { source: SourceWithItems; onFree?: (id: string, free: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const color = sourceColor(source);

  const items = source.items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);
  // Livre hoje (lista vazia): reporta e migra pra lista "Livre hoje".
  useEffect(() => {
    onFree?.(source.id, items.length === 0);
  }, [items.length, source.id, onFree]);
  // "tudo no carrinho" é o feito desta fonte (chave identity, sem reset por data)
  const { collapsed, fold } = useFold(
    source.id,
    items.length > 0 && items.every((it) => isDone(sourceKey(source.id, it.id, it.id))),
  );
  if (items.length === 0) return null;

  const money = (v: number) => formatMoney(v, i18n.language, user?.currency);
  const total = shoppingTotal(items);
  const shown = items.slice(0, SHOPPING_TODAY_CAP);
  const extra = items.length - shown.length;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={source} color={color} fold={fold} />
      {!collapsed &&
        shown.map((it) => {
          const key = sourceKey(source.id, it.id, it.id);
          const done = isDone(key);
          return (
            <label key={it.id} className="eut-shop-line eut-item" data-incart={done ? "1" : "0"}>
              <input type="checkbox" className="eut-check-input" checked={done} onChange={() => onToggle(key, !done)} />
              <span className="eut-check" aria-hidden="true" style={{ color }}>
                <span className="eut-mark">✓</span>
              </span>
              <span className="eut-shop-name">{it.title}</span>
              <span className="eut-shop-line-total">{money(shoppingLineTotal(it))}</span>
            </label>
          );
        })}
      {!collapsed && (
        <div className="eut-shop-total-row">
          <span className="eut-shop-total-label">{t("today.shopTotal")}</span>
          <span className="eut-shop-total-value" style={{ color }}>
            {money(total)}
          </span>
        </div>
      )}
      {!collapsed && (
        <Link to="/source/$sourceId" params={{ sourceId: source.id }} className="eut-card-link eut-pill-quiet">
          {extra > 0 ? t("today.shopMore", { count: extra }) : t("today.open")}
        </Link>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// CALENDÁRIO — ocorrências de hoje, expandidas no servidor, riscáveis (mesma
// chave §7 do Calendário; o autor preferiu manter o riscar — decisão 2026-07-02).
// Renderiza null se não houver evento hoje (não polui o Today com card vazio).
// ---------------------------------------------------------------------------
export function CalendarTodayCard({
  source,
  sources = [source],
  date,
  isDone,
  onToggle,
  onFree,
}: SharedProps & {
  source: SourceWithItems;
  sources?: SourceWithItems[];
  date: Date;
  onFree?: (id: string, free: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const temporal = useAccountTemporal();
  const today = isoDate(date);
  const accountZone = useAccountTimeZone();
  const { data: occurrences } = useCalendarAgenda(
    sources.map((calendar) => calendar.id),
    today,
    today,
    accountZone,
  );
  const color = sourceColor(source);
  const colors = new Map(sources.map((calendar) => [calendar.id, sourceColor(calendar)]));
  const calendarNames = new Map(sources.map((calendar) => [calendar.id, calendar.title]));
  const cardSource = sources.length > 1 ? { ...source, title: t("nav.calendar") } : source;

  // reporta ao Hoje se está livre (sem compromissos) — só quando a agenda carregou (não pisca).
  useEffect(() => {
    if (occurrences) onFree?.(source.id, occurrences.length === 0);
  }, [occurrences, source.id, onFree]);

  const { collapsed, fold } = useFold(
    source.id,
    !!occurrences && occurrences.length > 0 && occurrences.every((o) => isDone(o.source_key)),
  );

  // livre hoje: some daqui e entra na lista "Livre hoje" (o Hoje decide pelo reporte acima).
  if (!occurrences || occurrences.length === 0) return null;

  return (
    <article className="eut-source-card" data-fold={collapsed ? "1" : "0"}>
      <CardHead source={cardSource} color={color} fold={fold} />
      {!collapsed &&
        occurrences.map((o) => {
          // hora de início E fim direto (Ryan: o fim só aparecia ao abrir o evento)
          const start = o.viewer_start_time ?? o.start_time;
          const end = o.viewer_end_time ?? o.end_time;
          const hhmm = o.all_day || !start ? null : formatClockRange(start, end, i18n.language, temporal);
          const eventTitle = o.event_kind === "birthday" ? t("calendar.birthday.of", { name: o.title }) : o.title;
          const eventWithCalendar =
            sources.length > 1 ? `${eventTitle} · ${calendarNames.get(o.source_id) ?? ""}` : eventTitle;
          const label = hhmm ? `${hhmm} · ${eventWithCalendar}` : eventWithCalendar;
          return (
            <SwipeRow
              key={o.event_id + o.date}
              right={{
                label: t(isDone(o.source_key) ? "today.swipeUndo" : "today.swipeDone"),
                onTrigger: () => onToggle(o.source_key, !isDone(o.source_key)),
              }}
            >
              <DoneItem
                title={label}
                done={isDone(o.source_key)}
                onToggle={() => onToggle(o.source_key, !isDone(o.source_key))}
                color={colors.get(o.source_id) ?? color}
              />
            </SwipeRow>
          );
        })}
      {!collapsed && (
        <Link to="/calendar" className="eut-card-link eut-pill-quiet">
          {t("today.openAgenda")}
        </Link>
      )}
    </article>
  );
}
