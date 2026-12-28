// src/features/areas/AreaShared.tsx — peças compartilhadas entre o hub (/areas)
// e a página da categoria (/areas/$categoryId): color picker, galeria essencialista,
// modal de criação e a linha de fonte. Movidas 1:1 do AreasPage na reformulação
// hub+página (2026-07-03) — sem mudança de lógica.

import { Select } from "@/components/Select";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./areas.module.css";
import workspace from "./workspace.module.css";
import { useTranslation } from "react-i18next";
import { swatchLabel } from "@/lib/colorName";
import { Link, useNavigate, type LinkProps } from "@tanstack/react-router";
import { SHAREABLE_TYPES, type SourceType } from "@shared/types";
import { GALLERY, type GalleryEntry } from "@shared/templates";
import { isRetiredSource } from "@shared/retiredTools";
import {
  useSources,
  useCreateSource,
  useCreateFromTemplate,
  useUpdateSource,
  useDeleteSource,
  useUpdateItem,
  type SourceWithItems,
} from "@/lib/sources";
import { useSourceLinks } from "@/features/source/SourceLinks";
import { SharePanel } from "@/features/source/SharePanel";
import { useCategories } from "@/lib/categories";
import { useActiveScenario, matchScenario } from "@/lib/scenarios";
import { SourceIcon } from "@/components/SourceIcon";
import { ObjectMenu } from "@/components/ObjectMenu";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { RoutineMover } from "./ScenarioBar";
import { useModalA11y } from "@/lib/useModalA11y";

// ══════════════════════════════════════════════════════════════════════════════
//  A PRATELEIRA — peças da tela-de-botões de Áreas (direção "Prateleira", 2026-07-13).
//  Áreas deixou de ser "listas dentro de categorias" e virou uma tela de BOTÕES: cada
//  botão é uma PASTA (abre a página da área) ou um ATALHO/FONTE (abre a página da fonte
//  direto). Forma editorial (cabeçalho monumental, cards com fita na cor, sussurro do
//  conteúdo real) roubada do protótipo firelink, vestida nos tokens do eutimea.
// ══════════════════════════════════════════════════════════════════════════════

/** Glifo de PASTA — traço fino e sóbrio. Categorias são do usuário (nome/cor livres),
 * então a pasta não tem ícone de domínio: a identidade vem da fita colorida + do nome. */
export function FolderGlyph({ size = 23 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 6.6a2 2 0 0 1 2-2h3.3a2 2 0 0 1 1.5.7l1 1.1a2 2 0 0 0 1.5.7h5.7a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

/** Sussurro do conteúdo real de uma fonte: os primeiros títulos, dado do usuário (nunca t()). */
export function sourceWhisper(src: SourceWithItems): string | null {
  const titles = src.items
    .filter((i) => !i.hidden && i.kind !== "anchor" && i.title.trim() !== "")
    .slice(0, 3)
    .map((i) => i.title);
  return titles.length > 0 ? titles.join(" · ") : null;
}

/** Cabeçalho monumental (stem+gema → eyebrow → título Cinzel Decorative → régua-gema → data).
 * `accent` tinge a gema/stem na cor do contexto (o acento na raiz, a cor da pasta na área). */
export function AreaHeader({
  eyebrow,
  title,
  sub,
  date,
  accent,
  small,
  area,
}: {
  eyebrow: string;
  title: string;
  sub?: string;
  date?: string;
  accent?: string;
  small?: boolean;
  area?: boolean;
}) {
  const style = accent
    ? ({ "--hd": accent, "--hd-glow": `color-mix(in srgb, ${accent} 26%, transparent)` } as CSSProperties)
    : undefined;
  return (
    <header className={`eut-ax-header${area ? " is-area" : ""} eut-ax-a1`} style={style}>
      <div className="eut-ax-eyebrow">{eyebrow}</div>
      <h1 className={`eut-ax-title eut-type-page-title${small ? " is-sm" : ""}`}>{title}</h1>
      {sub && <p className="eut-ax-sub">{sub}</p>}
      <div className="eut-ax-rule" aria-hidden="true">
        <i />
        <i />
      </div>
      {date && <p className="eut-ax-date">{date}</p>}
    </header>
  );
}

/** Cabeça de seção — versalete + tracinho. */
export function AreaSectionHead({ title, sub, accent }: { title: string; sub?: ReactNode; accent?: string }) {
  const style = accent ? ({ "--hd": accent } as CSSProperties) : undefined;
  return (
    <div className="eut-ax-sechead" style={style}>
      <span className="eut-ax-sectitle">{title}</span>
      {sub && <span className="eut-ax-secsub">{sub}</span>}
    </div>
  );
}

/** O CARD-BOTÃO. Um de dois papéis, distinguidos pela FORMA (3B, decisão do autor 2026-07-18):
 *  - pasta  → corpo de pasta: ABA no topo + volumes empilhados + ícone de pasta na moldura.
 *  - fonte  → card liso com prévia do conteúdo e ↗ quieto (o selo de 11px "PASTA/ATALHO" morreu
 *             — colidia com títulos no mobile e não sobrevivia ao bater de olho).
 * `kindLabel` segue existindo pro leitor de tela (aria); `badge` = texto visível extra
 * (ex.: o NOME DO DONO numa fonte compartilhada). `menu` = o "⋯" de gestão, SEMPRE visível,
 * pousado no canto do card (fora do link — abrir o menu nunca navega). O modo Editar morreu
 * aqui (2026-07-25): a ação vive no objeto, um toque, sem estado de tela. */
export function AreaCard({
  kind,
  kindLabel,
  badge,
  name,
  whisper,
  color,
  icon,
  to,
  params,
  search,
  menu,
  dim,
}: {
  kind: "folder" | "source";
  kindLabel: string;
  badge?: string | null;
  name: string;
  whisper?: string | null;
  color: string;
  icon: ReactNode;
  to?: string;
  params?: Record<string, string>;
  search?: Record<string, string>;
  menu?: ReactNode;
  dim?: boolean;
}) {
  const { t } = useTranslation();
  const cls = `eut-ax-card${kind === "folder" ? " is-folder" : ""}${dim ? " is-dim" : ""}`;
  const style = { "--cat-color": color } as CSSProperties;
  // Nome em branco vira card OCO — só o ícone, sem nada pra ler nem pra reconhecer.
  // O nome pode chegar vazio por API, por cópia ou pela mão de um membro;
  // com etiqueta o card volta a ser um objeto que dá pra abrir, renomear e apagar.
  const nomeVisivel = name.trim() || t("tasks.untitled");
  // `to` dinâmico foge da união tipada do router; params e search casam em runtime.
  const destination = { to, params, search } as unknown as LinkProps;
  const card = (
    <Link {...destination} className={cls} style={style} aria-label={`${kindLabel} · ${nomeVisivel}`}>
      <span className="eut-ax-card-icon" aria-hidden="true">
        {icon}
      </span>
      {kind === "source" && badge && (
        <span className="eut-ax-card-kind" aria-hidden="true">
          {badge}
        </span>
      )}
      <span className="eut-ax-card-name" data-untitled={name.trim() ? undefined : "1"}>
        {nomeVisivel}
      </span>
      {whisper && <span className="eut-ax-card-whisper">{whisper}</span>}
      <span className="eut-ax-card-go" aria-hidden="true">
        →
      </span>
    </Link>
  );
  if (!menu) return card;
  return (
    <div className="eut-ax-cardwrap" style={style}>
      {card}
      <span className="eut-ax-card-menu">{menu}</span>
    </div>
  );
}

/** O "⋯" de uma FONTE — o mesmo menu no hub (fonte solta) e na página da área. Fecha os dois
 *  buracos históricos: RENOMEAR fonte (o PATCH sempre aceitou `title`; nenhuma tela mandava)
 *  e APAGAR fonte solta (as ferramentas só existiam dentro de categoria real). */
export function SourceMenu({ source, currentCatId }: { source: SourceWithItems; currentCatId: string | null }) {
  const { t } = useTranslation();
  const categories = useCategories();
  const updateSource = useUpdateSource();
  const deleteSource = useDeleteSource();
  const [shareOpen, setShareOpen] = useState(false);
  const shareable = (SHAREABLE_TYPES as string[]).includes(source.type);
  // Uma fonte pode ter uma SEÇÃO DE TAREFAS vinculada (a pílula "Tarefas" dentro dela, 0020) — as
  // tarefas moram no quadro canônico, não na fonte. Apagar a fonte sempre soltou o vínculo e
  // manteve tudo, sem perguntar: quem tinha criado a lista PELA fonte via as tarefas sobreviverem
  // e lia como defeito. Agora a fonte pergunta a mesma coisa que a seção pergunta — mesma escolha,
  // mesma casa, e "junto" continua sendo a lixeira, não o fim.
  const { linkedSectionId, taskSource } = useSourceLinks(source);
  const updateTask = useUpdateItem(taskSource?.id ?? "");
  const linkedTasks =
    linkedSectionId && taskSource
      ? (taskSource.items ?? []).filter((it) => {
          const p = (it.payload ?? {}) as Record<string, unknown>;
          return p.section === linkedSectionId && p.state !== "trashed";
        })
      : [];
  const folders = categories.data ?? [];
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const folderLabel = (folder: (typeof folders)[number]) => {
    const parent = folder.parent_id ? folderById.get(folder.parent_id) : null;
    return parent ? `${parent.name} · ${folder.name}` : folder.name;
  };
  return (
    <>
      <ObjectMenu
        ariaLabel={`${t("areas.options")} · ${source.title}`}
        renameValue={source.title}
        onRename={(name) => updateSource.mutate({ id: source.id, title: name })}
      >
        {(close) => (
          <>
            {shareable && (
              <button
                type="button"
                className="eut-omenu-item"
                role="menuitem"
                onClick={() => {
                  setShareOpen(true);
                  close();
                }}
              >
                {source.shared_role ? t("share.members") : t("share.share")}
              </button>
            )}
            <div className="eut-omenu-row">
              <span className="eut-omenu-rowlabel">{t("areas.moveTo")}</span>
              <Select
                ariaLabel={t("areas.moveTo")}
                value={currentCatId ?? ""}
                options={[
                  { value: "", label: t("areas.uncategorized") },
                  ...folders.map((c) => ({ value: c.id, label: folderLabel(c) })),
                ]}
                onChange={(v) => {
                  const next = v === "" ? null : v;
                  if (next !== currentCatId) {
                    updateSource.mutate({ id: source.id, category_ids: next ? [next] : [] });
                    close();
                  }
                }}
              />
              <span className="eut-omenu-rowlabel">{t("help.noArea")}</span>
            </div>
            <RoutineMover source={source} labeled />
            <button
              type="button"
              className="eut-omenu-item"
              role="menuitem"
              onClick={() => {
                updateSource.mutate({ id: source.id, archived: !source.archived_at });
                close();
              }}
            >
              {t(source.archived_at ? "assistant.run.restore" : "assistant.run.archive")}
            </button>
            <button
              type="button"
              className="eut-omenu-item"
              role="menuitem"
              onClick={() => {
                updateSource.mutate({ id: source.id, hidden: !source.hidden });
                close();
              }}
            >
              {source.hidden ? t("areas.unhide") : t("areas.hide")}
            </button>
            <ConfirmDelete
              wrapClassName="eut-omenu-del"
              label={t("areas.deleteSource")}
              triggerLabel={t("areas.deleteSource")}
              question={linkedTasks.length > 0 ? t("areas.confirmDeleteSourceTasks") : t("areas.confirmDeleteSource")}
              confirmLabel={linkedTasks.length > 0 ? t("tasks.keepTasks") : t("areas.delete")}
              altLabel={
                linkedTasks.length > 0 ? t("tasks.deleteSectionWithTasks", { count: linkedTasks.length }) : undefined
              }
              onAlt={
                linkedTasks.length > 0
                  ? () => {
                      for (const it of linkedTasks) {
                        updateTask.mutate({
                          itemId: it.id,
                          payload: { ...(it.payload ?? {}), section: "", state: "trashed" },
                        });
                      }
                      deleteSource.mutate(source.id);
                      close();
                    }
                  : undefined
              }
              onConfirm={() => {
                deleteSource.mutate(source.id);
                close();
              }}
            />
          </>
        )}
      </ObjectMenu>
      {shareOpen && shareable && <SharePanel source={source} onLeave={() => setShareOpen(false)} />}
    </>
  );
}

/** Card fantasma "+ nova área / + nova fonte" — criação visível, nunca competindo. */
export function AreaGhostCard({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="eut-ax-card is-ghost" onClick={onClick}>
      <span className="eut-ax-plus" aria-hidden="true">
        +
      </span>
      <span className="eut-ax-ghost-lbl">{label}</span>
    </button>
  );
}

// -------- paleta das categorias (--cat-1..7) --------
export const CAT_COLORS = [
  "var(--cat-1)",
  "var(--cat-2)",
  "var(--cat-3)",
  "var(--cat-4)",
  "var(--cat-5)",
  "var(--cat-6)",
  "var(--cat-7)",
] as const;

// (o modo "do zero"/Avançado morreu em 2026-07-25 — a galeria é a única porta; tipos de papel
// automático — tasks, calendar — nascem sozinhos pelos próprios portais)

/** A cor menos usada da paleta — pasta nova (de topo OU subpasta) nunca nasce cinza.
 * Compartilhada pelo hub (/areas) e pela página da pasta (/areas/$categoryId): as duas criam
 * pasta com a MESMA regra de cor (paridade subpasta/pasta-de-topo). */
export function nextCategoryColor(allCats: { color: string | null }[]): string {
  const used = allCats.map((c) => c.color);
  let best: string = CAT_COLORS[0];
  let bestCount = Infinity;
  for (const c of CAT_COLORS) {
    const n = used.filter((u) => u === c).length;
    if (n < bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return best;
}

export function ColorPicker({ value, onChange }: { value: string | null; onChange: (c: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="eut-color-picker">
      {CAT_COLORS.map((c, i) => (
        <button
          key={c}
          type="button"
          className="eut-color-dot"
          data-active={value === c ? "1" : "0"}
          aria-pressed={value === c}
          style={{ background: c }}
          onClick={() => onChange(c)}
          aria-label={swatchLabel(t, c, i)}
        />
      ))}
    </div>
  );
}

// Galeria ESSENCIALISTA: poucas áreas certas; variação (divisão de treino) é escolha DENTRO da
// criação (na própria página). Singleton some enquanto a fonte existir.
// 1B (decisão do autor 2026-07-18): o clique NÃO cria mais — abre a 2ª etapa (nomear com fantasma
// + exemplos em pílulas + Criar explícito). Mata a fonte-fantasma de quem só espiava e o
// "criei corrida e virou card de treino" (a fonte nasce nomeada). Singleton (Sorteio/Ritmo) tem
// nome canônico e papel único — segue criando direto, como antes.
function GalleryPicker({
  categoryId,
  existingTypes,
  initialGalleryId,
  categoryOptions,
  onPendingChange,
  onDone,
}: {
  categoryId: string | null;
  existingTypes: Set<SourceType>;
  initialGalleryId?: string;
  categoryOptions?: { id: string; name: string }[];
  onPendingChange?: (pending: boolean) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const fromTemplate = useCreateFromTemplate();
  const createSource = useCreateSource();
  const pending = fromTemplate.isPending || createSource.isPending;
  const [picked, setPicked] = useState<GalleryEntry | null>(
    () => GALLERY.find((entry) => entry.id === initialGalleryId && !entry.singleton && !isRetiredSource(entry)) ?? null,
  );
  const [name, setName] = useState("");
  const [selectedCategory, setSelectedCategory] = useState(categoryId ?? "");
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const categoryLabelId = useId();

  // categoryId null = criar SOLTO na raiz (atalho) — category_ids: []
  const cats = selectedCategory ? [selectedCategory] : [];
  // O Ritmo nasce na aba dele. O Agora é cartão único: some da galeria enquanto existir.
  const visible = GALLERY.filter(
    (g) => !isRetiredSource(g) && g.type !== "rhythm" && !(g.singleton && existingTypes.has(g.type)),
  );

  // Título congelado no idioma do usuário (D17, CONTRACTS §8): o que a pessoa digitou (obrigatório
  // na 2ª etapa) ou — no singleton, que cria direto — o rótulo localizado, resolvido AGORA e
  // gravado verbatim. Nunca re-traduzido depois.
  const finish = async (g: GalleryEntry, resolvedTitle: string) => {
    if (g.type === "reading_list") {
      onDone();
      void navigate({ to: "/reading" });
      return;
    }
    if (pending || running.current) return;
    running.current = true;
    onPendingChange?.(true);
    setFailed(false);
    try {
      let newId: string | null = null;
      if (g.template) {
        const res = await fromTemplate.mutateAsync({
          template_id: g.template,
          title: resolvedTitle,
          category_ids: cats,
        });
        newId = res.source.id;
      } else {
        const res = await createSource.mutateAsync({
          title: resolvedTitle,
          type: g.type,
          // Treino nasce "vazio" e marcado p/ o setup guiado (modalidade → divisão) na página.
          ...(g.type === "workout" ? { config: { setup: "pending" } } : {}),
          category_ids: cats,
        });
        newId = res.source.id;
      }
      onDone();
      // Criar LEVA DIRETO pra coisa criada — a pessoa vê o que nasceu e já começa a preencher (o
      // empty-state de cada fonte ensina ali). O Sorteio mora no /now (não tem página própria).
      if (newId) {
        if (g.type === "picker") void navigate({ to: "/now" });
        else void navigate({ to: "/source/$sourceId", params: { sourceId: newId } });
      }
    } catch {
      setFailed(true);
    } finally {
      running.current = false;
      onPendingChange?.(false);
    }
  };

  const pick = (g: GalleryEntry) => {
    if (g.type === "reading_list") {
      onDone();
      void navigate({ to: "/reading" });
      return;
    }
    if (g.singleton) {
      void finish(g, t(`areas.gallery.${g.id}.label`));
      return;
    }
    setPicked(g);
    setName("");
    setFailed(false);
  };

  // O seletor da casa, como no resto do app: o <select> nativo trazia o foco laranja e a roda do Android.
  const chooseArea = categoryOptions && (
    <div className={workspace.galleryArea}>
      <span id={categoryLabelId}>{t("areas.title")}</span>
      <Select
        ariaLabel={t("areas.title")}
        value={selectedCategory}
        disabled={pending}
        onChange={setSelectedCategory}
        options={[
          { value: "", label: t("areas.manage.unassigned") },
          ...categoryOptions.map((area) => ({ value: area.id, label: area.name })),
        ]}
      />
    </div>
  );

  // ── 2ª etapa: o tipo virou cabeçalho; nome com fantasma (aceita exemplo ou digita o seu) ──
  if (picked) {
    const examples = t(`areas.gallery.${picked.id}.examples`).split("|").filter(Boolean);
    return (
      <div className="eut-tpl-step2">
        {chooseArea}
        <div className="eut-tpl-step2-head">
          <span className="eut-tpl-icon">
            <SourceIcon type={picked.type} />
          </span>
          <span className="eut-tpl-step2-type">{t(`areas.gallery.${picked.id}.label`)}</span>
          <span className="eut-tpl-blurb">{t(`areas.gallery.${picked.id}.blurb`)}</span>
        </div>
        <label className="eut-tpl-step2-q" htmlFor="eut-tpl-name">
          {t("areas.create2.q")}
        </label>
        <input
          id="eut-tpl-name"
          autoFocus
          className="eut-hub-new-input"
          value={name}
          maxLength={160}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
          placeholder={examples[0] ?? ""}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim()) void finish(picked, name.trim());
          }}
        />
        {examples.length > 0 && (
          <div className="eut-tpl-chips">
            {examples.map((ex) => (
              <button
                key={ex}
                type="button"
                disabled={pending}
                className="eut-tpl-chip"
                data-active={name === ex ? "1" : "0"}
                onClick={() => setName(ex)}
              >
                {ex}
              </button>
            ))}
          </div>
        )}
        <div className="eut-tpl-step2-actions">
          <button
            type="button"
            className="eut-hub-new-submit"
            disabled={!name.trim() || pending}
            onClick={() => void finish(picked, name.trim())}
          >
            {t("areas.create")}
          </button>
          <button
            type="button"
            disabled={pending}
            className="eut-tpl-step2-back"
            onClick={() => {
              setPicked(null);
              setFailed(false);
            }}
          >
            {t("areas.create2.back")}
          </button>
        </div>
        {failed && <p role="alert">{t("first.saveError")}</p>}
      </div>
    );
  }

  return (
    <>
      {chooseArea}
      <div className="eut-tpl-grid">
        {visible.map((g) => (
          <button key={g.id} type="button" className="eut-tpl-card" disabled={pending} onClick={() => pick(g)}>
            <span className="eut-tpl-icon">
              <SourceIcon type={g.type} />
            </span>
            <span className="eut-tpl-name">{t(`areas.gallery.${g.id}.label`)}</span>
            <span className="eut-tpl-blurb">{t(`areas.gallery.${g.id}.blurb`)}</span>
          </button>
        ))}
      </div>
      {failed && <p role="alert">{t("first.saveError")}</p>}
    </>
  );
}

// Modal de criação: SÓ a galeria (a aba "Avançado" morreu em 2026-07-25 — pedido do autor,
// eco do amigo dele: "o usuário não quer muitas opções; tem que dar pra usar sem pensar").
// A galeria cobre tudo que se cria à mão; Tarefas e Calendário nascem sozinhos pelos portais.
//
// S4 (2026-07-18): fechar por Cancelar/Esc/clique-fora NÃO rola a página — o backdrop é
// `position: fixed`. `useModalA11y` (o mesmo hook do EventDialog) prende o foco dentro
// enquanto o modal existe e devolve pro gatilho ao desmontar.
export function NewSourceForm({
  categoryId,
  categoryName,
  initialGalleryId,
  categoryOptions,
  onDone,
}: {
  // categoryId null = criar SOLTO na raiz de Áreas (o atalho — pedido do autor 2026-07-13)
  categoryId: string | null;
  categoryName?: string;
  initialGalleryId?: string;
  categoryOptions?: { id: string; name: string }[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const sources = useSources();
  const activeScenario = useActiveScenario();
  const [pending, setPending] = useState(false);
  const close = () => {
    if (!pending) onDone();
  };
  const dialogRef = useModalA11y<HTMLDivElement>(close);
  const titleId = useId();

  // Singleton some enquanto existir na rotina ativa; tipos globais mantêm o escopo global.
  // dedupe de singleton conta só as fontes PRÓPRIAS — uma singleton COMPARTILHADA comigo (ex.: a
  // agenda/tarefas do parceiro) não me impede de criar a minha (o membro não é dono dela).
  const existingTypes = new Set<SourceType>(
    (sources.data ?? [])
      .filter((s) => s.shared_role !== "member" && matchScenario(s, activeScenario))
      .map((s) => s.type as SourceType),
  );

  return createPortal(
    <div className={`${styles.page} eut-modal-backdrop`} onClick={close}>
      <div
        ref={dialogRef}
        className="eut-modal"
        role="dialog"
        aria-modal="true"
        aria-busy={pending}
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {categoryName && <div className="eut-modal-eyebrow">{t("areas.addIn", { name: categoryName })}</div>}
        <h2 className="eut-modal-title" id={titleId}>
          {t("areas.modalTitle")}
        </h2>
        <p className="eut-modal-text">{t("areas.modalText")}</p>

        <div className="eut-hub-new-form">
          <GalleryPicker
            categoryId={categoryId}
            existingTypes={existingTypes}
            initialGalleryId={initialGalleryId}
            categoryOptions={categoryOptions}
            onPendingChange={setPending}
            onDone={onDone}
          />
        </div>

        <button type="button" disabled={pending} className="eut-modal-cancel" onClick={close}>
          {t("areas.cancel")}
        </button>
      </div>
    </div>,
    document.body,
  );
}
