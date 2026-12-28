import { MuteToggle } from "@/components/MuteToggle";
import { muteKey } from "@shared/notificationMutes";
import { isNativeApp } from "@/lib/native";
import { useFirstAction } from "@/features/onboarding/FirstActionGuide";
import { useActionDraft } from "@/features/onboarding/useActionDraft";
// src/features/tasks/TasksBoard.tsx — Tarefas (tipo `tasks`). Coluna estreita à la Things.
//
// Auditoria de estrutura (2026-07-29) — três mudanças de fundo, não de pixel:
//
// 1. A tarefa ganhou QUANDO (`payload.date`, opcional). O norte do produto é o Things 3, que se
//    organiza por tempo; aqui só havia seções e "tom", e o Hoje era obrigado a despejar o quadro
//    inteiro (com um teto de 6 escondendo o resto). Marcar um dia é o gesto que TIRA do hoje o que
//    é de semana que vem. Não é prazo: sem data segue sendo o normal, e data que passou não vira
//    "atrasada" — aparece hoje, com o dia dito em voz baixa.
// 2. "Ordenar por urgência" MORREU. Ela pegava o `tom` — vocabulário descritivo (tranquilo, leve,
//    foco, urgente, livre) — e o transformava numa escala de 0 a 4, com "livre" empatando com
//    "sem tom" no fundo da lista. Isso é ranquear o trabalho da pessoa por um humor: placar
//    disfarçado, e a coisa que o produto promete não fazer. No lugar entrou uma LENTE que
//    reagrupa sem hierarquizar (por seção · por data): eixo, não pódio.
// 3. Reordenação manual DE VERDADE (⋯ da linha → mover ↑/↓). Antes "manual" era só a ordem de
//    criação congelada — não havia como puxar pro topo o que importa, o gesto central do Things.
//    Por menu (não só arrastar): funciona no teclado, no leitor de tela e no toque.
//
// Gestão por objeto no "⋯" (o modo Editar está morto no app inteiro). Criar e editar usam o MESMO
// componente (TaskComposer) em superfícies diferentes: criar é a linha no pé da lista, editar é a
// folha — ver ./composer.ts. NADA de dado muda de lugar: completion = source_key (CONTRACTS §1–2);
// estado em payload {section, tone, note, date, state}; seções em source.config.sections[].
//
// 0025 (docs/ENCRYPTION.md): seção passa a ser {id,label} — mesmo modelo de shelves/disciplines
// (Livros/Estudos). `id` é o que trafega em `payload.section` e nas chaves de `section_links`
// (referência estrutural, nunca texto); `label` é o que a pessoa digitou — o servidor cifra o
// rótulo, o cliente só enxerga o par já resolvido (não sabe nem precisa saber da cifra).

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

/** Alinhado a `addItemSchema.title` em shared/schemas.ts. */
const TASK_TITLE_MAX = 280;

const TONES = ["tranquilo", "leve", "foco", "urgente", "livre"] as const; /* v4 R4c: o tom livre entra */
type Tone = (typeof TONES)[number];
type TaskCreateJob = { title: string; time: string; input: AddItem };
type Filter = TaskFilter;
/** Lente de leitura: por que eixo o quadro se agrupa. Nenhuma delas ordena por importância. */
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
  // hoje REATIVO (vira sozinho à meia-noite): "hoje/amanhã" da linha nunca envelhece na aba aberta
  const todayIso = isoDay(useToday());

  // Todo quadro tem uma casa inicial. Em quadros antigos ela é virtual até a próxima escrita de
  // configuração; tarefas sem seção ou apontando para uma seção removida também caem nela.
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

  // N17: uma seção pode ser VINCULADA a uma Área (life-area). O vínculo mora em
  // source.config.section_links[<id da seção>] = <category_id> (aditivo, sem coluna; 0025: chave
  // por ID, antes era por nome). O cabeçalho da seção mostra o ponto na cor da área + o nome dela.
  // Vínculo órfão (área apagada) resolve pra nada — a seção fica, sem etiqueta ("cascade calmo").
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
  // Ações em lote: modo de seleção nas Abertas; o toque na linha marca, a barra de baixo age.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (filter !== "open") {
      setSelecting(false);
      setSelected(new Set());
    }
  }, [filter]);
  // A lente persiste POR CONTA (localStorage, mesmo pacto de useLearned): sai e volta, o quadro
  // abre do jeito que você deixou. Chave nova (`tasks_lens`) — a antiga guardava "urgency", que
  // deixou de existir; a allowlist descarta o valor velho sozinha, sem migração.
  const [lens, setLens] = usePersistedChoice<Lens>("tasks_lens", "section", LENSES);
  // N26 (handoff proposta B, 2026-07): seletor de seção HORIZONTAL — filtra a lista por seção.
  // "" é "Tudo" (nomes de seção nunca são vazios: addSection exige trim()). Persiste POR CONTA;
  // a allowlist é a lista de seções ATUAL na leitura (protege contra lixo de uma seção já apagada).
  const [sectionFilter, setSectionFilter] = usePersistedChoice<string>("tasks_section_filter", "", ["", ...sectionIds]);
  // CRIAR e EDITAR deixaram de ser o mesmo estado (direção A, 2026-08-17). Criar é uma linha que
  // se abre no PÉ DA LISTA, com o quadro vivo em cima — nunca uma folha por cima do que você veio
  // ver. Editar continua na folha: aí a lista já cumpriu o papel dela e o objeto é que está em
  // discussão. A regra de o-que-fica-aberto vive em ./composer.ts, pura e testada — o estado
  // impossível que causou o bug de 08-17 deixou de ser expressável (ver o cabeçalho de lá).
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
  // null é "Tudo" no sorteio. Ele não reaproveita o filtro da lista depois de aberto: a moldura
  // deixa explícito de onde a escolha vem, em vez de esconder uma regra num estado já existente.
  const [drawScope, setDrawScope] = useState<string | null>(null);
  const [drawnItemId, setDrawnItemId] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false); // confirmação inline da lixeira (sem confirm() do navegador)
  const [moreOpen, setMoreOpen] = useState(false);
  const editInFlight = useRef(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [completionWarningId, setCompletionWarningId] = useState<string | null>(null);
  // 40rem = o mesmo corte do bloco de celular em tasks.module.css. No resto da tela, não contamos
  // seções: medimos os chips contra o espaço realmente livre na barra.
  const narrow = useMediaQuery("(max-width: 40rem)");
  const sectionControlsRef = useRef<HTMLDivElement>(null);
  const sectionTabsRef = useRef<HTMLSpanElement>(null);
  const sectionExtrasRef = useRef<HTMLDivElement>(null);
  const sectionTabsWidthRef = useRef(0);
  const [useSectionPicker, setUseSectionPicker] = useState(narrow);
  const [resizeTick, setResizeTick] = useState(0);
  const sectionSignature = sections.map((section) => `${section.id}:${section.label}`).join("|");

  // Ao trocar as seções, renderiza a fileira uma vez para atualizar a sua largura natural antes
  // de decidir se ela cabe. Em resize, a largura já medida basta e o picker pode voltar a chips.
  useLayoutEffect(() => {
    sectionTabsWidthRef.current = 0;
    setUseSectionPicker(narrow);
  }, [narrow, sectionSignature]);

  useLayoutEffect(() => {
    const controls = sectionControlsRef.current;
    if (!controls) return;

    const update = () => {
      // No picker, os controles extras ficam menores porque "+ seção" mora dentro do menu. Não
      // reavaliamos ali, ou a barra alternaria sem parar entre as duas formas. Ao redimensionar a
      // janela, voltamos a montar a fileira e medimos de novo com todos os controles presentes.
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
    // Volta para a fileira e MEDE de novo no próximo layout (resizeTick). Sem a nova medida, um
    // resize que não mudava a largura da barra (o teclado do celular abrindo) deixava os chips
    // espalhados mesmo quando não cabiam.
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
  }, [narrow, sectionSignature, sectionFilter, addingSection, resizeTick]);

  // seção apagada ENQUANTO filtrada nela: volta pra "Tudo". A allowlist do usePersistedChoice só
  // valida na 1ª leitura (mount) — isto cobre a remoção no meio da mesma sessão.
  useEffect(() => {
    if (sectionFilter && !sectionIds.includes(sectionFilter)) setSectionFilter("");
  }, [sectionFilter, sectionIds]);

  const occurrenceDateOf = (item: SourceItem) => {
    if (!taskRecurrence(item.payload)) return taskDate(item.payload);
    // Em Feitas, mostra a última ocorrência concluída (senão a série sempre "avança" e a tarefa
    // feita some da lista / parece reaberta ao editar).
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
    // Uma ocorrência concluída avança a série; a marca anterior continua no histórico. O limite
    // é apenas uma defesa contra payload corrompido, nunca uma janela de retenção.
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

  // NÃO existe efeito ligando "quadro vazio" a `editing`. Existia — e era o bug de 2026-08-17: o
  // quadro vazio renderiza o compositor por conta própria, mas o efeito também punha `editing` em
  // "new" pra que o Salvar de lá caísse no ramo de criação. Ao gravar a PRIMEIRA tarefa, o efeito
  // reabria "new" no intervalo entre gravar e o item chegar do servidor; quando o item chegava, o
  // quadro montava JÁ com a folha de cadastro aberta e vazia por cima ("cadastro e o modal não sai
  // e não mostra minhas tarefas"). Agora o compositor do vazio grava por `createTask`, direto, e
  // `editing` é só da folha — quem nunca abriu a folha nunca a vê.

  // recorte conforme filtro (Abertas/Feitas/Arquivo/Lixeira)
  const visible = useMemo(() => {
    if (filter === "archived") return items.filter((it) => stateOf(it) === "archived");
    if (filter === "trash") return items.filter((it) => stateOf(it) === "trashed");
    return items.filter((it) => {
      if (stateOf(it) !== "active") return false;
      const done = isDone(it.id);
      return filter === "open" ? !done : done;
    });
  }, [items, filter, doneKeys]);

  // N26: filtro de seção — só existe nas visões ativas (a barra vive ao lado do toggle
  // Abertas/Feitas; Arquivo/Lixeira não têm barra, então não filtram). Aplica ANTES do
  // agrupamento — seção e data são eixos alternativos, nunca simultâneos.
  const bySection = useMemo(() => {
    if (!isActiveView || !sectionFilter) return visible;
    return visible.filter((it) => resolvedSectionOf(it) === sectionFilter);
  }, [visible, isActiveView, sectionFilter, sectionIds]);

  // a mesma seção some do rodapé "arquivar feitas": arquivar só o que está diante do olho, nunca
  // um número maior escondendo tarefas de OUTRA seção que a pessoa nem está vendo agora.
  const doneActiveCount = items.filter(
    (it) => stateOf(it) === "active" && isDone(it.id) && (!sectionFilter || resolvedSectionOf(it) === sectionFilter),
  ).length;

  const whenLens = isActiveView && lens === "when";
  // linhas com o "quando" já lido — a lógica de ordem/grupo mora em ./when.ts (pura, testada)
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

  // ordem: pela lente. "por seção" = ORDEM MANUAL (position, que o ⋯ da linha muda de verdade);
  // "por data" = data crescente, sem data por último mantendo a ordem manual entre si.
  const ordered = useMemo(() => {
    if (!whenLens) return bySection;
    return [...whenRows].sort(compareWhen).map((r) => r.it);
  }, [whenLens, bySection, whenRows]);

  // 0025: payload.section guarda o ID — a LINHA precisa do rótulo pra exibir (o id nunca aparece
  // na tela). Mapa único, reusado pelo agrupamento por seção logo abaixo.
  const sectionLabelById = useMemo(() => new Map(sections.map((s) => [s.id, s.label] as const)), [sections]);

  const hasSections = sections.length > 0;
  const selectedSection = sectionFilter ? (sections.find((section) => section.id === sectionFilter) ?? null) : null;
  // Quantas tarefas VIVAS a seção segura — o número que a confirmação mostra antes de destruir.
  // Já na lixeira não conta: levar pra lixeira o que já está lá não é uma escolha.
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
  // com uma seção filtrada, todo item já pertence a ela — agrupar por seção viraria 1 grupo só
  // repetindo o nome que já está selecionado na barra (cabeçalho redundante); mostra lista lisa.
  const sectionGrouped = isActiveView && !whenLens && hasSections;
  const groups = useMemo(() => {
    if (whenLens) {
      const gs = groupByWhen(whenRows, todayIso);
      // um grupo só = cabeçalho repetindo o óbvio (quadro inteiro sem data, p.ex.) → lista lisa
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
      // Seção VAZIA aparece em "Abertas" (direção A): quem cria a estrutura antes de escrever
      // precisa ver a estrutura que criou, senão a seção nova some no instante em que nasce e o
      // gesto não deixa rastro. Nas outras visões (Feitas/Arquivo/Lixeira) ela não entra — ali o
      // cabeçalho vazio não diria nada, só empilharia ruído sobre o que a pessoa foi conferir.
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

  // lista realmente vazia (pós filtro de seção + agrupamento) — sem isto, filtrar pra uma seção
  // sem tarefas na visão atual deixava a área em branco (visible.length ainda > 0). Havendo
  // GRUPO na tela a frase geral não vem: cada seção vazia já diz que está vazia, e as duas juntas
  // ("Nenhuma tarefa aberta." em cima de "Nada nesta seção ainda.") diziam a mesma coisa duas vezes.
  const isEmpty = groups ? groups.length === 0 : ordered.length === 0;
  // primeira chegada de todas (nunca houve tarefa): a frase é outra — "nada aqui ainda" fala do
  // quadro; "nenhuma tarefa aberta" fala de um recorte, e num quadro zerado soa como filtro.
  const neverUsed = items.length === 0;
  const firstCompose = neverUsed && composing && firstAction?.kind === "task" && !firstAction.createdOn;

  // Mover só existe onde a ordem É a manual: na lente por data quem manda é o dia, e um "mover"
  // que não mexe em nada visível seria um botão mentiroso.
  const canMove = isActiveView && !whenLens;

  // ---- mutações ----
  // N26: com a lista filtrada numa seção, a tarefa nova já nasce nela — senão nasceria "sem
  // seção" e sumiria da vista filtrada assim que salva (leitura: "criei e sumiu").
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

  // O gatilho do sorteio é UM botão que mora em dois lugares possíveis: no cabeçalho da rota
  // /tasks (onde REGRAS_DE_TELA §2 manda ação de tela morar) ou, sem cabeçalho próprio, na barra
  // de controle. Portal em vez de duplicar o JSX: um só botão, um só estado, nenhuma chance de os
  // dois divergirem. O slot só é procurado DEPOIS da montagem — no primeiro render ele não existe.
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
   * `keepOpen` decide o que acontece DEPOIS de gravar uma tarefa nova.
   *
   * T4 (GTD, análise 2026-07-18) fez o editor continuar aberto pra despejar várias em série. Só
   * que terminar UMA tarefa é o caso comum, e a folha ficava aberta cobrando outra: "preferia que
   * o modal fechasse, quando fecha tá fácil de clicar em nova tarefa de novo" (relato de usuário,
   * 2026-08-05). Então quem manda é o GESTO: clicar no botão é dizer "terminei" e fecha; Enter,
   * que é o gesto de quem está digitando, continua abrindo a próxima (seção e data ficam — é o
   * caso de despejar várias do mesmo dia; título, tom e nota zeram).
   *
   * Com a linha no pé da lista isso ficou barato de verdade: a tarefa gravada aparece na lista
   * logo acima do campo, então "e a próxima" acontece olhando pro que acabou de entrar.
   *
   * O título entra na fila e o campo zera neste gesto. Esperar a gravação voltar para aceitar
   * o próximo Enter perdia a tarefa: o campo não desabilitava, o clique era descartado, e o
   * zerar tardio apagava o que já tinha sido digitado por cima. Fechar o compositor não tira
   * da fila o que já foi aceito.
   */
  // Enter repetido (tecla segurada, ou keydown e submit no mesmo toque) chegava duas vezes com o
  // mesmo rascunho antes do re-render limpar o campo, e virava tarefa duplicada (#63 C2).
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

  /** Editar tarefa existente (folha). Sempre fecha: não existe "próxima" ao editar. */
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
      // PATCH substitui o payload INTEIRO no servidor: preserva o que o editor não gerencia.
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
        // Em Feitas: se a chave de conclusão muda (virar/desligar série), migra a marca e avisa.
        // Sem isso a tarefa "reabre" na lista Abertas sem a pessoa pedir.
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

  /** Arrastar para a esquerda: a tarefa vai para amanhã, mantendo a hora que tiver. */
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
    // Série: a próxima ocorrência não herda subtarefas marcadas (nem no "Concluir mesmo assim").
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

  /** Mover uma casa dentro da lista visível: dois PATCH de UMA coluna (CONTRACTS §10). */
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
  // Criar seção de DENTRO do compositor (direção A): cria (se for nova) e já a escolhe no
  // rascunho. Nome repetido não duplica — reaproveita a que existe e só seleciona.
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
  /** Excluir a seção tem DOIS destinos honestos pro que estava dentro, e quem escolhe é a pessoa:
   *  soltar as tarefas (o padrão, que a confirmação sempre prometeu) ou levá-las junto. "Junto"
   *  aqui é a LIXEIRA, não o fim: a casa já tem lixeira com restaurar, e apagar de vez o que o
   *  usuário talvez só quisesse arquivar seria a única ação irreversível do quadro. */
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
    // N17: solta também o vínculo com a Área (se houver) — a seção deixou de existir.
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
      // filtrado numa seção: toda linha visível já é daquela seção — a etiqueta na linha
      // (ou o cabeçalho de grupo, no agrupamento por seção) ficaria repetindo o óbvio.
      hideSection={sectionGrouped || !!sectionFilter}
      // 0025: payload.section é o ID — a linha mostra o RÓTULO (nunca o id).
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

  // NÃO existe mais um ramo separado pro quadro vazio (direção A, 2026-08-17). O quadro vazio
  // ERA um formulário de 5 campos: chegar em Tarefas era chegar numa cobrança, sem poder olhar,
  // sem poder montar as seções antes ("me obrigando a criar tarefa"). Agora é o mesmo quadro de
  // sempre, com uma frase quieta no lugar da lista e as duas portas de sempre à mão. O caminho
  // continua mostrado — só deixou de ser obrigatório.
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
      {/* UMA fileira de controle, não duas (auditoria 2026-08-17): a barra "Abertas·Feitas + ···"
          ficava CENTRALIZADA (empurrada pelo margin-left:auto do toggle) e a barra de seção logo
          abaixo ficava ALINHADA À ESQUERDA — nada na forma dizia que eram parentes, lia como
          acidente. E duas fileiras inteiras de chrome antes da 1ª tarefa é caro numa tela de
          844px. Aqui vira um único cabeçalho: seção (estrutura, "onde estou") à esquerda,
          estado + "···" (ajuste de visão) à direita — mesmo eixo esquerda/direita nas duas visões
          (ativa E arquivo/lixeira), então nunca há o que comparar. */}
      <div className="tasks-controlbar">
        <div className="tasks-controlbar-left" ref={sectionControlsRef}>
          {isActiveView ? (
            <>
              {/* Seletor de seção — filtra a lista (aplica ANTES do agrupamento). A fileira fica
                  enquanto TODOS os chips cabem. Assim quatro nomes curtos continuam diretos, mas
                  dois nomes longos não viram uma faixa cortada. No estreito, ou quando a fileira
                  realmente não cabe, vira menu vertical: um toque abre, um toque escolhe. */}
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
              {/* Botão solto de criar seção: some no celular quando JÁ há seção (o "TUDO ▾" vira o
                  caminho — o "+ nova seção" mora dentro do menu dele, ver SectionPickerPanel).
                  Continua aqui no desktop (pílulas, sem aperto de espaço) e no celular enquanto
                  não existe NENHUMA seção — aí ele é a única coisa na linha e precisa dizer, por
                  extenso, qual é o caminho. */}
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
                          {/* A segunda saída só aparece quando há o que levar: seção vazia não
                            precisa perguntar sobre tarefa nenhuma. */}
                          <ConfirmDelete
                            wrapClassName="eut-omenu-del"
                            label={t("tasks.deleteSection")}
                            triggerLabel={t("tasks.deleteSection")}
                            question={t("tasks.confirmDeleteSection")}
                            confirmLabel={t("tasks.keepTasks")}
                            altLabel={
                              sectionCount > 0 ? t("tasks.deleteSectionWithTasks", { count: sectionCount }) : undefined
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
              {/* Sem slot de cabeçalho (é o caso de /source/$id, que já tem cabeçalho próprio) o
                  botão fica aqui, como sempre esteve. Com slot (/tasks) ele sobe pro topo, ao lado
                  de Compartilhar — e devolve à faixa de seções a largura que ocupava. */}
              {!drawSlot && !neverUsed && drawTrigger}
              <span className={tabs.tabs} role="tablist" aria-label={t("tasks.viewLabel")}>
                {(["open", "done"] as Filter[]).map((f) => (
                  <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => selectFilter(f)}>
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

      {drawSlot && isActiveView && !neverUsed && createPortal(drawTrigger, drawSlot)}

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

      {/* lista */}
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
                    {/* apagar seção mora no MESMO ⋯ usado pelo resto do app — era um ✕ direto
                      aqui, a única exceção do quadro. */}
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
                      // Com uma seção só, o "Adicionar tarefa" do topo já cria nela: a linha repetia a ação.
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

        {/* Criar mora AQUI, no pé da lista, e não numa folha por cima dela: a linha-fantasma se
            abre no lugar (Google Keep), com o quadro inteiro visível acima. Fechada, é uma linha;
            aberta, é o título mais uma fileira dizendo, com todas as letras, que o resto é
            OPCIONAL. Só nas visões ativas — no Arquivo/Lixeira não se escreve. */}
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

      {/* EDITAR continua na folha, e é o único caso que abre folha. O formulário é o MESMO
          componente do pé da lista (uma superfície, uma gramática): a diferença é só que, editando,
          os campos que já têm valor nascem abertos — o que você guardou não se esconde atrás de
          um chip. A folha vem de baixo no toque, do lado no desktop, com a lista viva atrás. */}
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
              // Série repetida não troca de data em lote: a data é o início da série.
              if ((action.kind === "today" || action.kind === "tomorrow") && taskRecurrence(it.payload)) continue;
              updateItem.mutate({ itemId: it.id, payload });
            }
            setSelecting(false);
            setSelected(new Set());
          }}
        />
      )}

      {/* rodapé de ações contextual */}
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

// ---------------------------------------------------------------------------
// Seletor de seção do CELULAR — menu vertical no lugar da faixa que rolava pro lado
// ---------------------------------------------------------------------------
// Mostra a seção em que você está e abre a lista inteira num toque. Reusa o painel do "···"
// (.tasks-more-menu), com a mesma trava de foco: sem ela o Tab escapa por trás do painel, que
// flutua sobre o quadro. Alinhado à ESQUERDA, porque o gatilho vive à esquerda da barra.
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
  /** "+ Nova seção" mora AQUI DENTRO no celular (não como botão solto ao lado): com seções já
      existindo, o "TUDO ▾" já é o caminho pra gerir seção — abrir e criar fica na mesma parada,
      em vez de duas portas competindo na mesma linha estreita. */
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
  // fechar o painel sempre desarma o "+ nova seção" pendente — o Esc do useModalA11y roda em
  // captura no document e chega ANTES do onKeyDown do input, então cancelar ali (não aqui) nunca
  // executaria; centralizar o reset em toda saída do painel cobre esse caminho também.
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
      {/* "+ nova seção" mora aqui — não como botão solto ao lado do "TUDO ▾" (competia demais
          numa fileira já apertada em 390px). Quem já vê a lista de seções vê o caminho de criar
          mais uma; quem ainda não tem NENHUMA seção continua vendo o "+ seção" por extenso fora
          deste menu (esta lista nem existe nesse caso — ver TasksBoard). */}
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

// ---------------------------------------------------------------------------
// "···" — menu discreto com o que é raro (lente, arquivo, lixeira)
// ---------------------------------------------------------------------------
// Foco preso (a11y): o painel flutua sobre o quadro (position: absolute, tasks.module.css) — sem
// trava, Tab escapava pra trás dele. `MoreMenuPanel` só monta enquanto `open`, então
// `useModalA11y` captura o botão "···" como gatilho, prende o Tab dentro do painel e devolve
// o foco a ele ao fechar (mesmo padrão de AreaShared/EventDialog/Planner FrameMenu).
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
      {/* lente: DOIS eixos de leitura, nenhum deles um ranking (a ordenação por "urgência",
          que ranqueava pelo tom, saiu daqui — ver o cabeçalho do arquivo) */}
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

// ---------------------------------------------------------------------------
// Linha de tarefa
// ---------------------------------------------------------------------------

/** "hoje" · "amanhã" · a data no formato da conta — o dia dito em voz baixa. Nunca "atrasada há N dias". */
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

/** "prazo hoje" · "prazo amanhã" · "prazo 06/11" — dito em voz baixa, como a data. */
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
  /** 0025: rótulo JÁ resolvido (payload.section é um id — a linha nunca mostra o id cru). */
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
  /** "Para depois": sai do Hoje sem perder a data nem a seção. */
  later?: boolean;
  onLater?: () => void;
  /** Modo de seleção em lote: a caixa e o toque na linha marcam a seleção, não concluem nem editam. */
  selecting?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  onTrash: () => void;
  onRestore: () => void;
  completionWarning: boolean;
  onCompleteWithPending: () => void;
  onToggleSubtask: (id: string, done: boolean) => void;
  /** Arrastar para a esquerda: passa para amanhã. Ausente quando não se aplica (série, já é amanhã). */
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
      {/* o tom é cor na linha: vira texto p/ leitor de tela (cor nunca é o único portador, T8) */}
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
        {/* Título/corpo abre a edição; a caixa à esquerda é que conclui. Clicar no nome concluía
            por engano e escondia o gesto de editar. */}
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
            {/* o quando vem primeiro na meta: é o dado que muda a decisão de hoje */}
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
            /* gestão por objeto no "⋯" (a gramática única do app): editar, mover, mandar pra lixeira */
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
                  {/* Fixar no Hoje: com alguma fixada, o Hoje mostra só as fixadas e as com data. */}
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
                  {/* a lixeira é reversível (tem "Restaurar"), então o rótulo diz pra onde vai —
                    apagar de vez só no "Esvaziar lixeira", esse sim com confirmação */}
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
  // Gestos no toque: direita conclui (ou reabre), esquerda passa para amanhã, segurar edita. A
  // caixa de marcar e o menu da linha continuam fazendo o mesmo por toque, mouse e teclado.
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

// ---------------------------------------------------------------------------
// Compositor — a MESMA superfície pra escrever e pra editar
// ---------------------------------------------------------------------------
// O formulário antigo abria os cinco campos de uma vez (título, quando, seção, tom, nota) e nada
// dizia quais eram obrigatórios: chegar em Tarefas era preencher cadastro. Aqui só o TÍTULO nasce
// aberto. O resto mora atrás de uma fileira de chips sob a palavra OPCIONAL, dita e não
// subentendida, e cada chip revela o próprio controle logo abaixo quando tocado — o gesto do
// Google Keep, onde os extras da nota são ícones no pé dela, nunca campos no caminho de escrever.
//
// Editando é diferente em UM ponto: o que já tem valor nasce revelado. Esconder atrás de um chip
// o que a pessoa guardou seria obrigá-la a caçar o próprio dado.

/** Os opcionais que abrem painel. "hoje/amanhã" não entram: são um toque, sem painel. */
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
  /** Editando uma tarefa existente: libera o "Não notificar" dela. */
  itemId?: string;
  draft: Draft;
  setDraft: (d: Draft) => void;
  sections: TaskSection[];
  todayIso: string;
  /** `keepOpen` só faz sentido criando: grava e deixa a linha aberta pra próxima (ver createTask). */
  onSave: (e: FormEvent, keepOpen?: boolean) => void | Promise<void>;
  onCancel: () => void;
  onCreateSection: (name: string) => Promise<boolean>;
  /** criando (não editando): muda o rótulo do botão e libera o Enter de "e a próxima" */
  isNew: boolean;
  assignees: { value: string; label: string }[];
  pending?: boolean;
  error?: string | null;
  /** Falha da fila de criação. O título é o que a pessoa escreveu, fora de `t()`. */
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

  // Aberto por escolha explícita. O estado inicial vem do rascunho (só no mount): editando, os
  // painéis que já têm valor já vêm abertos; criando, nasce tudo fechado.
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

  // O compositor vive no PÉ de uma lista que pode ser longa: no celular ele nasceria fora da
  // dobra, e a pessoa tocaria "escrever tarefa" sem ver nada acontecer. Só ao criar — a folha de
  // edição já se posiciona sozinha.
  const boxRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (isNew) boxRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [isNew]);
  // Fechar (Esc, Cancelar, salvar) devolve o foco a quem abriu o editor; sem isso ele caía no
  // <body> e o teclado recomeçava do topo da página (#63 B4).
  // Lido no render, antes do autoFocus do título levar o foco para dentro do editor.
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
  /** chip com valor diz o valor: "seção · Casa" em vez de um "seção" aceso sem dizer qual. */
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
        // Enter = "e a próxima": grava sem fechar, pra quem está despejando uma lista de cabeça.
        // O botão é que encerra. Ao EDITAR não há próxima, então Enter cai no submit normal.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
          if (!isNew) return;
          e.preventDefault();
          onSave(e, true);
        }}
      />

      {/* A palavra OPCIONAL abre a fileira e vale para todos os detalhes. */}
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

      {/* Painéis revelados. Cada um só existe enquanto o chip dele está aberto — fechados, não
          ocupam altura nenhuma, que é o ponto: o compositor em repouso é um campo e uma fileira. */}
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

      {/* Prazo: até quando precisa estar feita. Não mexe no "quando fazer". */}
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

      {/* A hora pertence a um dia: escolher hora sem data põe a tarefa em hoje. */}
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
          {/* Com hora, a tarefa avisa no horário; aqui a pessoa pode silenciar só esta. */}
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
          {/* criar seção SEM sair de onde se escreve: a queixa era ter que escolher entre seções
              que só existiam se você tivesse saído antes pra criá-las */}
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
            {/* v4 R4c: o nome acompanha a cor — o olho também lê */}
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
          {/* textarea (não input): Enter quebra linha p/ listar vários itens. O form salva pelo botão. */}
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
      {/* o atalho fica dito, não escondido: quem despeja uma lista inteira não perde o caminho */}
      {isNew && <p className="tasks-editor-tip">{t("tasks.enterKeepsOpen")}</p>}
    </form>
  );
}

/** Detalhes da repetição: a cada N, os dias da semana (semanal) e a data final. Toque e teclado. */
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
  // 2026-11-01 foi domingo: índice 0 a 6 na ordem segunda → domingo, como a semana do app.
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

/** Barra das ações em lote: fica no pé da tela, com alvo de toque, e some ao cancelar ou agir. */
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
