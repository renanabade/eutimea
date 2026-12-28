import { FirstActionGuide, useFirstAction } from "@/features/onboarding/FirstActionGuide";
// src/features/writing/WritingPage.tsx — "Caderno": UMA árvore à esquerda, o texto à direita.
//
// PASTA VOLTOU (2026-10-07), como contêiner: `kind = "folder"` só muda o ícone e o toque (abre e
// fecha em vez de abrir texto). A estrutura continua sendo a mesma árvore por parent_id, e uma
// página com página dentro segue valendo. Abaixo, o histórico de por que a dualidade antiga caiu.
//
// NÃO EXISTE MAIS PASTA. Existia `folder` e `page` como coisas diferentes, com ícone e destino
// diferentes: clicar numa abria um índice, na outra abria texto. A dualidade não se lia na tela
// (a diferença era um ponto minúsculo) e não pagava o que custava — página com página dentro faz
// o mesmo trabalho. Agora tudo é página, o "+" de cada linha cria uma página DENTRO dela, e o que
// distingue uma linha da outra é ter ou não ter filha, dito pelo caret.
//
// A coluna `kind` continua no banco por causa das linhas antigas; a tela NÃO A LÊ EM LUGAR NENHUM.
// Ela lia até 2026-08-15, e por isso a árvore mentia: o caret, a recursão, o alvo de soltar, os
// destinos do "Mover para…" e o próprio painel da direita perguntavam `kind === "folder"`, de modo
// que uma página criada dentro de outra (o caminho normal, hoje) NÃO APARECIA na árvore e clicar
// numa linha antiga de pasta não abria nada. A única pergunta que a tela faz agora é "tem filha?".
//
// A coluna mantém um degrau de indentação por nível,
// caret só em quem tem filha, "+"/"⋯" sempre visíveis, e
// realce da linha aberta sem barra solta na margem.
//
// Gestão vive NO OBJETO (o modo Editar morreu no app inteiro, 2026-07-25): ⋯ em cada linha da
// árvore com mover/apagar, renomear é o próprio título no editor.
// Editor com checkpoint local imediato; debounce 700ms só para envio remoto.

import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useSearch } from "@tanstack/react-router";
import { pushBackLayer } from "@/lib/backLayers";
import type { NotePage } from "@shared/types";
import { foldSimple } from "@shared/text";
import {
  useNotePages,
  useCreateNotePage,
  useUpdateNotePage,
  useNoteContentCheckpoint,
  useDeleteNotePage,
  useWritingConnection,
  marcarEditorAberto,
} from "@/lib/writing";
import { useCategories } from "@/lib/categories";
import { useAuth } from "@/lib/auth";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { api, ApiError } from "@/lib/api";
import { prepareNoteImage } from "./imageUpload";
import { useSaveOnExit } from "@/lib/saveOnExit";
import { useWritingPins } from "@/lib/writingPins";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { ObjectMenu } from "@/components/ObjectMenu";
import { countWords } from "./mdedit";
import { Editor } from "./Editor";
import { FolderGlyph, PageGlyph } from "./PageGlyph";
import { buildIndex, searchPages } from "./search";
import { NoteSharePanel } from "./NoteSharePanel";
import { WritingSyncStatus } from "./WritingRecovery";
import { shouldResumeWritingPage, shouldSeedWritingPage, subscribeWritingHome } from "./writingEntry";
import "./writing.css";
import styles from "./WritingPage.module.css";

// Teto do corpo da página (bate com o max do zod em updateNotePageSchema). Antes, passar disso
// fazia o save falhar em SILÊNCIO (só uma caption minúscula) e o texto se perdia ao fechar a aba
// (auditoria #5). Agora: maxLength na textarea barra no teto + contador visível + aviso próximo.
const NOTE_MAX = 100000;
const NOTE_WARN = 92000; // a partir daqui, aviso proeminente de que está chegando no limite
const TITLE_MAX = 160;

/** O título é uma linha na árvore e no breadcrumb: quebras coladas viram separadores de palavra. */
export function normalizeWritingTitle(value: string): string {
  return value.replace(/\r\n?|\n/g, " ");
}

/** Substitui a seleção pela colagem já normalizada, sem ultrapassar o teto do título. */
export function insertWritingTitlePaste(
  value: string,
  start: number,
  end: number,
  pasted: string,
  max = TITLE_MAX,
): { value: string; cursor: number } {
  const safeStart = Math.max(0, Math.min(start, value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, value.length));
  const room = Math.max(0, max - (value.length - (safeEnd - safeStart)));
  const inserted = normalizeWritingTitle(pasted).slice(0, room);
  return {
    value: value.slice(0, safeStart) + inserted + value.slice(safeEnd),
    cursor: safeStart + inserted.length,
  };
}

// -------- helpers da árvore (flat → nível atual / caminho) --------

/** Cadeia de pastas da raiz até `node` (inclusive). Guarda anti-ciclo: dado podre não trava a UI. */
function chainOf(byId: Map<string, NotePage>, node: NotePage | null): NotePage[] {
  const chain: NotePage[] = [];
  const seen = new Set<string>();
  let cur: NotePage | null = node;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parent_id ? (byId.get(cur.parent_id) ?? null) : null;
  }
  return chain;
}

/** Destino possível do "Mover para…". `id: null` = raiz (Caderno). */
interface MoveTarget {
  id: string | null;
  /** nome já resolvido (dado do usuário, ou "Sem título") */
  label: string;
  /** nome da mãe, pra desambiguar duas "Sem título" na lista — vazio quando mora na raiz */
  under: string;
}

/** Erros do PATCH parent_id mapeados por código pra copy própria (o resto vira "failed"). */
type MoveErrorCode = "circular_move" | "invalid_parent" | "failed";

// -------- glifo de pasta (1 traço, herda currentColor — mesmo espírito do SourceIcon) --------

// Marca de DIVIDIDA: duas cabeças, um traço, herda currentColor — mesma família do PageGlyph.
// Discreta de propósito (só o contorno, tamanho de caption): é informação de contexto, não um
// selo. Aparece na linha da página que tem convidados.
function PeopleGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M16 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20" />
      <circle cx="9" cy="7" r="3.2" />
      <path d="M22 20v-1.5a4 4 0 0 0-3-3.87" />
      <path d="M16.5 4.1a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

// -------- breadcrumb (raiz = nome da aba; segmentos são dados do usuário, nunca t()) --------

function Crumbs({
  chain,
  onGo,
  leaf,
}: {
  chain: NotePage[];
  onGo: (folderId: string | null) => void;
  /** Último segmento não-navegável (ex.: a página aberta no editor). Com ele,
   * TODAS as pastas da cadeia viram botão; sem ele, a última é o "current". */
  leaf?: string;
}) {
  const { t } = useTranslation();
  return (
    <nav className="wr-crumbs" aria-label={t("writing.breadcrumb")}>
      <button type="button" className="wr-crumb" onClick={() => onGo(null)}>
        {t("writing.title")}
      </button>
      {chain.map((f, i) => {
        const current = leaf === undefined && i === chain.length - 1;
        const segTitle = f.title.trim() || t("writing.untitled");
        return (
          <span key={f.id} className="wr-crumb-seg">
            <span className="wr-crumb-sep" aria-hidden>
              /
            </span>
            {current ? (
              <span className="wr-crumb current" aria-current="location" title={segTitle}>
                {segTitle}
              </span>
            ) : (
              <button type="button" className="wr-crumb" onClick={() => onGo(f.id)} title={segTitle}>
                {segTitle}
              </button>
            )}
          </span>
        );
      })}
      {leaf !== undefined && (
        <span className="wr-crumb-seg">
          <span className="wr-crumb-sep" aria-hidden>
            /
          </span>
          <span className="wr-crumb current" aria-current="location" title={leaf}>
            {leaf}
          </span>
        </span>
      )}
    </nav>
  );
}

// -------- "Mover para…": um CAMPO, não a árvore inteira dentro de um menu --------
//
// Antes o ⋯ despejava a árvore achatada com indentação, e ela crescia junto com o Caderno: virava
// uma segunda coluna dentro de um menuzinho, com barra de rolagem própria. Pior: encostar nessa
// barra fechava o menu (o ObjectMenu fecha em qualquer clique fora do painel), então tentar rolar
// desfazia tudo. Hierarquia não cabe num popover.
//
// Agora é o que o Notion faz: um campo. Sem digitar nada, aparecem a raiz e as páginas mexidas por
// último — que é para onde a pessoa move em quase todo caso. Digitando, filtra por nome. No máximo
// cinco linhas: nunca rola, nunca tem barra.
function MoveField({
  node,
  all,
  onPick,
}: {
  node: NotePage;
  all: NotePage[];
  onPick: (parentId: string | null) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const raiz = t("writing.title");

  const alvos = useMemo<MoveTarget[]>(() => {
    const here = node.parent_id ?? null;
    const termo = foldSimple(q.trim());
    const byId = new Map(all.map((p) => [p.id, p] as const));
    const out: MoveTarget[] = [];

    // a raiz encabeça a lista (é o destino mais pedido: "tira isso de dentro daquilo")
    if (here !== null && (termo === "" || foldSimple(raiz).includes(termo))) {
      out.push({ id: null, label: raiz, under: "" });
    }

    const candidatas = all.filter((p) => {
      if (p.shared_root || p.shared_role === "member") return false; // árvore de outra conta não é minha pra mexer
      if (p.id === node.id || p.id === here) return false; // ele mesmo, e onde já mora
      return !isSelfOrDescendant(all, node.id, p.id); // dentro de si = ciclo (o server recusaria)
    });

    const comNome = candidatas.map((p) => ({
      p,
      label: p.title.trim() || t("writing.untitled"),
    }));
    const filtradas = termo === "" ? comNome : comNome.filter((c) => foldSimple(c.label).includes(termo));

    // sem termo: as mexidas por último. Com termo: quem COMEÇA com ele primeiro.
    filtradas.sort((a, b) => {
      if (termo !== "") {
        const ca = Number(foldSimple(a.label).startsWith(termo));
        const cb = Number(foldSimple(b.label).startsWith(termo));
        if (ca !== cb) return cb - ca;
      }
      return b.p.updated_at.localeCompare(a.p.updated_at);
    });

    for (const c of filtradas) {
      if (out.length >= 5) break;
      const mae = c.p.parent_id ? byId.get(c.p.parent_id) : null;
      out.push({
        id: c.p.id,
        label: c.label,
        under: mae ? mae.title.trim() || t("writing.untitled") : "",
      });
    }
    return out;
  }, [all, node, q, raiz, t]);

  return (
    <div className="wr-move">
      <span className="eut-omenu-rowlabel">{t("writing.move")}</span>
      <input
        autoFocus
        type="text"
        className="wr-move-input"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("writing.moveWhere")}
        aria-label={t("writing.move")}
        // Enter escolhe o primeiro da lista: quem digitou o nome já sabe onde quer soltar.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || alvos.length === 0) return;
          e.preventDefault();
          onPick(alvos[0]!.id);
        }}
      />
      {alvos.length === 0 ? (
        <p className="wr-move-none">{t("writing.moveNone")}</p>
      ) : (
        <div className="wr-move-list">
          {alvos.map((tg) => (
            <button
              key={tg.id ?? "root"}
              type="button"
              className="wr-move-opt"
              role="menuitem"
              onClick={() => onPick(tg.id)}
            >
              <span className="wr-move-opt-name">{tg.label}</span>
              {tg.under && <span className="wr-move-opt-under">{tg.under}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Conteúdo do ⋯ de uma linha. É componente próprio (e não JSX solto) porque o "mover" tem estado:
 *  o painel troca de cara quando você escolhe mover. Como o ObjectMenu só monta o conteúdo com o
 *  painel ABERTO, fechar e reabrir volta ao menu de duas linhas sem precisar limpar nada. */
function TreeRowMenu({
  node,
  all,
  allowMove,
  allowDelete,
  pinned,
  canMoveUp,
  canMoveDown,
  onTogglePin,
  onMoveUp,
  onMoveDown,
  onMove,
  onDelete,
}: {
  node: NotePage;
  all: NotePage[];
  /** Mover é reestruturar a árvore — só o dono do espaço faz isso (o worker responde 403 pro
   *  convidado). Num galho de outra conta, o menu fica só com a lixeira. */
  allowMove: boolean;
  allowDelete: boolean;
  pinned: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onTogglePin: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMove: (parentId: string | null) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [movendo, setMovendo] = useState(false);
  const name = node.title.trim() || t("writing.untitled");
  const dentro = countInside(all, node.id);

  return (
    <ObjectMenu ariaLabel={`${t("writing.menu")} · ${name}`}>
      {(close) =>
        movendo ? (
          <MoveField
            node={node}
            all={all}
            onPick={(pid) => {
              onMove(pid);
              close();
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className="eut-omenu-item"
              role="menuitem"
              onClick={() => {
                onTogglePin();
                close();
              }}
            >
              {t(pinned ? "writing.unpin" : "writing.pin")}
            </button>
            {/* Arrastar cobre o computador; no toque não existe arrasto HTML5, então este é o
                caminho completo — e o único que funciona por teclado. */}
            {allowMove && (
              <>
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  disabled={!canMoveUp}
                  onClick={() => {
                    onMoveUp();
                    close();
                  }}
                >
                  {t("writing.moveUp")}
                </button>
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  disabled={!canMoveDown}
                  onClick={() => {
                    onMoveDown();
                    close();
                  }}
                >
                  {t("writing.moveDown")}
                </button>
                <button type="button" className="eut-omenu-item" role="menuitem" onClick={() => setMovendo(true)}>
                  {t("writing.move")}
                </button>
              </>
            )}
            {allowDelete && (
              <ConfirmDelete
                wrapClassName="eut-omenu-del"
                label={t("writing.delete")}
                triggerLabel={t("writing.delete")}
                question={dentro > 0 ? t("writing.confirmDeleteInside", { count: dentro }) : t("writing.confirmDelete")}
                confirmLabel={t("writing.delete")}
                onConfirm={onDelete}
              />
            )}
          </>
        )
      }
    </ObjectMenu>
  );
}

// -------- editor de uma página (reusa o autosave do note) --------

function PageEditor({
  page,
  crumbs,
  insideCount,
  discardIfEmpty,
  onBack,
  backDest: backDestProp,
  narrow,
  navigationControl,
  onGo,
  onOpenPage,
  onCreatePage,
  pageTitles,
}: {
  page: NotePage;
  /** Páginas onde esta mora (raiz→mãe), pro breadcrumb do editor. */
  crumbs: NotePage[];
  /** Quantas páginas caem junto se esta for apagada (cascade) — muda a pergunta da lixeira. */
  insideCount: number;
  /** Esta página pode ser DESCARTADA ao sair, se continuar sem título e sem corpo? Só o pai sabe:
   *  vale exclusivamente pra página que o APP semeou sozinho no Caderno vazio. */
  discardIfEmpty: boolean;
  onBack: () => void;
  /** Nome do destino do "←" quando ele não é a pasta-mãe (no celular, volta pra árvore). */
  backDest?: string;
  /** Celular: a faixa de ações fica em uma linha; o caminho completo aparece logo abaixo. */
  narrow: boolean;
  navigationControl?: ReactNode;
  onGo: (folderId: string | null) => void;
  onOpenPage: (id: string) => void;
  onCreatePage: () => Promise<{ id: string }>;
  pageTitles: Record<string, string>;
}) {
  const { t } = useTranslation();
  const content = useNoteContentCheckpoint(page.id);
  const del = useDeleteNotePage();

  const [title, setTitle] = useState(page.title);
  const [body, setBody] = useState(page.body);
  const [saved, setSaved] = useState(true);
  // Honestidade no status: se o PATCH falhar (ex.: corpo passou dos 100k → 400 do zod),
  // dizer "não salvou" em vez de deixar um "salvando…" eterno mentindo.
  const [saveError, setSaveError] = useState<"tooLong" | "failed" | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const isMember = page.shared_role === "member"; // página de galho compartilhado (edito conteúdo, não estrutura)
  // ...mas o que EU criei dentro do galho é minha escrita, e some pela minha mão (0042). Com
  // filhas dentro, não: o DELETE cascateia e o que caiu ali pode ser do dono.
  const podeApagar = !isMember || (page.shared_mine === true && insideCount === 0);
  // Estava vazia ao ABRIR? Junto com `discardIfEmpty` (que só o pai sabe conceder), é o que
  // autoriza o descarte ao sair. Uma página que JÁ tinha texto nunca some por ficar vazia.
  const openedEmpty = useRef(page.title.trim() === "" && page.body.trim() === "").current;
  const editSeq = useRef(0);
  const mounted = useRef(true);
  const latest = useRef({ title, body, discardIfEmpty, unsaved: false, pending: null as Promise<NotePage> | null });
  // Events update this ref before React renders. Cleanup/blur never read an older keystroke.
  latest.current.discardIfEmpty = discardIfEmpty;
  // HTTP may render before the encrypted local replica hydrates the same page.
  // Adopt its recovered content only before this editor has received any keystroke.
  useLayoutEffect(() => {
    if (editSeq.current !== 0) return;
    latest.current.title = page.title;
    latest.current.body = page.body;
    setTitle(page.title);
    setBody(page.body);
  }, [page.id, page.title, page.body]);
  const schedule = (patch: { title?: string; body?: string }) => {
    const seq = ++editSeq.current;
    const snapshot = { title: patch.title ?? latest.current.title, body: patch.body ?? latest.current.body };
    Object.assign(latest.current, snapshot);
    latest.current.unsaved = true;
    setSaved(false);
    setSaveError(null);
    const pending = content.checkpoint(snapshot);
    latest.current.pending = pending;
    void pending.then(
      () => {
        if (seq === editSeq.current) latest.current.unsaved = false;
        if (!mounted.current || seq !== editSeq.current) return;
        setSaved(true);
        setSaveError(null);
      },
      () => {
        if (!mounted.current || seq !== editSeq.current) return;
        setSaveError(snapshot.body.length > NOTE_MAX ? "tooLong" : "failed");
      },
    );
  };
  const flush = () => content.flush();
  // No celular o voltar do Android faz o mesmo que o "←": salva e volta para a lista. Sem isso a
  // página não muda a URL e o voltar pulava o Caderno inteiro, indo para a tela anterior.
  const backRef = useRef(() => {});
  backRef.current = () => {
    flush();
    onBack();
  };
  useEffect(() => (narrow ? pushBackLayer(() => backRef.current()) : undefined), [narrow]);

  // Página em branco JÁ ABRE ESCREVENDO: o cursor cai no título sozinho. Sem isto, clicar em "+"
  // dava uma página aberta e um cursor em lugar nenhum — a pessoa tinha que mirar no título pra
  // começar, num app cujo ponto inteiro é tirar passos entre "quero anotar" e anotar. Só quando a
  // página está vazia: numa página com texto, roubar o foco atrapalharia quem veio só ler.
  const tituloRef = useRef<HTMLTextAreaElement>(null);
  const corpoRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (openedEmpty) tituloRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    const field = tituloRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [title]);

  // Enquanto este editor existe, a árvore de páginas não revalida no foco (ver src/lib/writing.ts):
  // um refetch no meio do autosave devolveria o texto velho pro cache. O par montar/desmontar é
  // simétrico, então o StrictMode em dev fecha em zero.
  useEffect(() => {
    marcarEditorAberto(true);
    return () => marcarEditorAberto(false);
  }, []);

  // Reuse work already started by the input event. Async work begun at pagehide is
  // not a durability guarantee: only a completed local transaction is recoverable.
  useSaveOnExit(
    () => content.flush(),
    () => latest.current.unsaved,
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const l = latest.current;
      if (openedEmpty && l.discardIfEmpty && l.title.trim() === "" && l.body.trim() === "") {
        // Keep content/delete ordering for the exclusively seeded empty page.
        const discard = () => {
          if (content.isCurrent()) del.mutate(page.id);
        };
        if (l.pending) void l.pending.then(discard, discard);
        else discard();
      }
    };
  }, []);

  // "← <destino>" no voltar (Regras de Tela §2): a pasta-mãe pelo NOME (dado do usuário,
  // nunca t()) — ou a raiz do Caderno quando a página mora nela. Bate com o alvo do onBack.
  const backFolder = crumbs.length > 0 ? crumbs[crumbs.length - 1] : null;
  const backDest = backDestProp ?? (backFolder ? backFolder.title.trim() || t("writing.untitled") : t("writing.title"));

  return (
    <div className="wr-editor">
      <div className="wr-editor-bar">
        {navigationControl}
        <button
          type="button"
          className="wr-back"
          onClick={() => {
            flush();
            onBack();
          }}
          title={backDest}
        >
          <span className="wr-back-arrow" aria-hidden>
            ←
          </span>
          <span className="wr-back-dest">{backDest}</span>
        </button>
        {/* No desktop o caminho divide a faixa com as ações. No celular ele vai logo abaixo para
            preservar todos os pais clicáveis sem apertar status e menu na mesma linha. */}
        {!narrow && (
          <Crumbs
            chain={crumbs}
            onGo={(id) => {
              flush();
              onGo(id);
            }}
            leaf={title.trim() || t("writing.untitled")}
          />
        )}
        <span className={`wr-status${saveError ? " error" : ""}`} aria-live="polite">
          {saved
            ? t("writing.saved")
            : saveError
              ? t(saveError === "tooLong" ? "writing.tooLong" : "writing.notSaved")
              : t("writing.saving")}
        </span>
        <div className="wr-editor-actions">
          {/* O botão Editar/Feito MORREU aqui. Não existe modo de leitura numa tela de escrever:
              Word, Docs, Notion, Bear — em nenhum você precisa sair do texto pra ver o texto.
              Era o erro de estrutura por trás do bug do negrito. Agora a página é uma superfície
              só, e o que sobra na barra são as ações da PÁGINA (compartilhar, apagar). */}
          {/* Ações secundárias da página ficam juntas no mesmo ⋯ usado pelos demais objetos.
              No mobile isso evita a segunda linha solta "Compartilhar / ×"; a confirmação
              continua inline e o membro de um galho compartilhado nunca recebe apagar. */}
          <ObjectMenu ariaLabel={`${t("writing.options")} · ${title.trim() || t("writing.untitled")}`}>
            {(close) => (
              <>
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  onClick={() => {
                    setShareOpen((v) => !v);
                    close();
                  }}
                >
                  {t("share.share")}
                </button>
                {podeApagar && (
                  <ConfirmDelete
                    wrapClassName="eut-omenu-del"
                    label={t("writing.deletePage")}
                    triggerLabel={t("writing.deletePage")}
                    question={
                      insideCount > 0
                        ? t("writing.confirmDeleteInside", { count: insideCount })
                        : t("writing.confirmDelete")
                    }
                    confirmLabel={t("writing.delete")}
                    onConfirm={() => del.mutate(page.id, { onSuccess: onBack })}
                  />
                )}
              </>
            )}
          </ObjectMenu>
        </div>
      </div>
      {narrow && (
        <Crumbs
          chain={crumbs}
          onGo={(id) => {
            flush();
            onGo(id);
          }}
          leaf={title.trim() || t("writing.untitled")}
        />
      )}

      {shareOpen && (
        <NoteSharePanel
          node={page}
          onLeave={() => {
            setShareOpen(false);
            onBack();
          }}
        />
      )}

      <textarea
        ref={tituloRef}
        className="wr-title-input"
        value={title}
        rows={1}
        maxLength={TITLE_MAX}
        onChange={(e) => {
          const next = normalizeWritingTitle(e.target.value);
          setTitle(next);
          schedule({ title: next });
        }}
        onPaste={(e) => {
          const field = e.currentTarget;
          const next = insertWritingTitlePaste(
            field.value,
            field.selectionStart ?? field.value.length,
            field.selectionEnd ?? field.value.length,
            e.clipboardData.getData("text/plain") || e.clipboardData.getData("text"),
          );
          e.preventDefault();
          setTitle(next.value);
          schedule({ title: next.value });
          window.requestAnimationFrame(() => {
            field.focus();
            field.setSelectionRange(next.cursor, next.cursor);
          });
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          // O foco no corpo também dispara o blur do título, que é a porta única do flush.
          // Se o editor ainda não expôs o nó (janela de montagem), salva mesmo assim.
          if (corpoRef.current) corpoRef.current.focus();
          else flush();
        }}
        onBlur={flush}
        aria-label={t("writing.titlePlaceholder")}
        placeholder={t("writing.titlePlaceholder")}
      />

      {/* UMA superfície. A formatação acontece no próprio texto (Tiptap/ProseMirror), como em
          qualquer editor decente — nada de asterisco na tela nem de trocar de modo pra ver o que
          se escreveu. O body segue markdown: richtext.ts + tiptapBridge.ts traduzem nas duas
          pontas, então cifra em repouso, compartilhamento e o índice não mudam. */}
      <Editor
        markdown={body}
        onChange={(md) => {
          setBody(md);
          schedule({ body: md });
        }}
        placeholder={t("writing.placeholder")}
        readOnly={false}
        ariaLabel={title.trim() || t("writing.untitled")}
        editorRef={corpoRef}
        onCreatePage={onCreatePage}
        onOpenPage={onOpenPage}
        pageTitles={pageTitles}
        onUploadImage={async (file) => {
          const upload = await prepareNoteImage(file);
          try {
            return await api.post<{ id: string }>(`/writing/${encodeURIComponent(page.id)}/images`, upload);
          } catch (error) {
            if (error instanceof ApiError && error.status === 413) throw new Error("quota_exceeded");
            throw error;
          }
        }}
      />
      {body.length >= NOTE_WARN && (
        <p className="wr-limit-warn" role="alert">
          {t("writing.nearLimit", { remaining: NOTE_MAX - body.length })}
        </p>
      )}
      {/* O contador só aparece quando já há texto PRA CONTAR. Ele ficava aceso desde a primeira
          palavra ("6 palavras · 29 de 100000 caracteres"), e uma anotação de três linhas não
          precisa de estatística embaixo — vira placar num app que não tem placar. O teto só é
          dito quando ele está perto o bastante pra importar. */}
      {countWords(body) >= 120 && (
        <div className="wr-count" data-warn={body.length >= NOTE_WARN ? "1" : "0"} aria-live="polite">
          {t("writing.wordCount", { count: countWords(body) })}
          {body.length >= NOTE_WARN * 0.6 && <> · {t("writing.charCount", { n: body.length, max: NOTE_MAX })}</>}
        </div>
      )}
    </div>
  );
}

// -------- linha de nó (pasta ou página) com menu ⋯ no próprio objeto (sempre visível) --------

// -------- árvore fixa: a coluna que não sai da tela --------
//
// O Caderno era navegação em PILHA: cada pasta trocava a tela inteira, então ir de uma página em
// "Casa" pra outra em "Leituras" custava subir, subir, descer, descer. A coluna lateral que
// existia mostrava só as IRMÃS da página aberta — meio caminho. Agora a hierarquia inteira fica
// visível o tempo todo e qualquer nó está a um clique de qualquer outro.
//
// O modelo de dados sempre aguentou isso: `note_pages` é self-referential desde a 0004
// (parent_id + kind + position). Quem não acompanhava era a tela.

// -------- onde o Caderno abre --------
//
// Retomar a ÚLTIMA página aberta. Era um painel branco esperando um clique — a pessoa chegava no
// Caderno e não havia nada, nem o que estava escrevendo dez minutos antes. Nenhuma referência boa
// faz isso: o Notion tem "Open on start: last visited page" como padrão e o Apple Notes reabre a
// última nota editada. A alternativa que existe por aí é a tela de boas-vindas com botões ("Get
// started with: Ask AI, Database, Form, Templates" do Notion) — vitrine de recurso, o oposto do
// que este app é.
//
// Guardado por conta no localStorage (mesma convenção `eut:<chave>:<conta>` do filtro de Tarefas).
// Se a página guardada tiver sumido, cai na mexida por último; se o Caderno estiver vazio, o
// semeador abre uma em branco.
const ULTIMA_KEY = "eut:writing_last_page";

function lerUltimaPagina(userId: string): string | null {
  try {
    return localStorage.getItem(`${ULTIMA_KEY}:${userId}`);
  } catch {
    return null;
  } // modo privado
}
function guardarUltimaPagina(userId: string, id: string): void {
  try {
    localStorage.setItem(`${ULTIMA_KEY}:${userId}`, id);
  } catch {
    /* modo privado: só não retoma */
  }
}

/** Filhas diretas de um nó, na ordem que o servidor mandou. Galho de outra conta fica de fora:
 * ele mora na seção "Compartilhado comigo" e não é filho de nada meu. */
function childrenOf(all: NotePage[], parentId: string | null): NotePage[] {
  return directWritingChildren(all, parentId);
}

/** Filhas diretas, na ordem persistida. A função é compartilhada pela árvore e pelo índice
 * dentro da página para que as duas superfícies nunca discordem sobre a hierarquia. */
export function directWritingChildren<T extends Pick<NotePage, "parent_id" | "position" | "shared_root">>(
  all: T[],
  parentId: string | null,
): T[] {
  return all
    .filter((p) => (p.parent_id ?? null) === parentId && !p.shared_root)
    .slice()
    .sort((a, b) => a.position - b.position);
}

/** Troca uma página de lugar entre irmãs. Posições distintas exigem só dois PATCHes; dados
 * legados com posições repetidas são normalizados uma vez para recuperar uma ordem inequívoca. */
export function writingPositionUpdates<T extends Pick<NotePage, "id" | "position">>(
  siblings: T[],
  id: string,
  direction: -1 | 1,
): Array<{ id: string; position: number }> {
  const ordered = siblings
    .map((page, index) => ({ page, index }))
    .sort((a, b) => a.page.position - b.page.position || a.index - b.index)
    .map(({ page }) => page);
  const from = ordered.findIndex((page) => page.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= ordered.length) return [];
  const target = ordered[to]!;
  const current = ordered[from]!;
  if (current.position !== target.position) {
    return [
      { id: current.id, position: target.position },
      { id: target.id, position: current.position },
    ];
  }
  [ordered[from], ordered[to]] = [ordered[to]!, ordered[from]!];
  return ordered.flatMap((page, position) => (page.position === position ? [] : [{ id: page.id, position }]));
}

export type WritingDropPlacement = "before" | "inside" | "after";

/** Calcula a ordem persistida de um arraste. As bordas da linha reordenam; o centro aninha. */
export function writingDropUpdates<T extends Pick<NotePage, "id" | "parent_id" | "position" | "shared_root">>(
  all: T[],
  draggedId: string,
  targetId: string,
  placement: WritingDropPlacement,
): Array<{ id: string; parent_id?: string | null; position: number }> {
  const dragged = all.find((page) => page.id === draggedId);
  const target = all.find((page) => page.id === targetId);
  if (!dragged || !target || dragged.id === target.id) return [];

  if (placement === "inside") {
    if ((dragged.parent_id ?? null) === target.id) return [];
    const position = directWritingChildren(all, target.id).reduce((max, page) => Math.max(max, page.position), -1) + 1;
    return [{ id: dragged.id, parent_id: target.id, position }];
  }

  const parentId = target.parent_id ?? null;
  const siblings = directWritingChildren(all, parentId).filter((page) => page.id !== dragged.id);
  const targetIndex = siblings.findIndex((page) => page.id === target.id);
  if (targetIndex < 0) return [];
  const insertion = targetIndex + (placement === "after" ? 1 : 0);
  siblings.splice(insertion, 0, dragged);

  return siblings.flatMap((page, position) => {
    const movedParent = page.id === dragged.id && (dragged.parent_id ?? null) !== parentId;
    if (!movedParent && page.position === position) return [];
    return [{ id: page.id, ...(movedParent ? { parent_id: parentId } : {}), position }];
  });
}

/** Quantas páginas caem JUNTO se este nó for apagado (o DELETE cascateia a subárvore inteira).
 * A pergunta da lixeira precisa desse número: "Apagar esta página?" numa página com dez dentro
 * seria mentira — e a única que perde o texto é a pessoa. */
function countInside(all: NotePage[], id: string): number {
  return childrenOf(all, id).reduce((n, kid) => n + 1 + countInside(all, kid.id), 0);
}

/** `nodeId` está na subárvore de `rootId` (ou é ele)? Trava o arrastar: uma página não entra em si
 * mesma nem numa filha sua. O servidor recusaria com `circular_move`; aqui nem deixa soltar. */
function isSelfOrDescendant(all: NotePage[], rootId: string, nodeId: string): boolean {
  if (rootId === nodeId) return true;
  const stack = [rootId];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const p of all) {
      if ((p.parent_id ?? null) !== id) continue;
      if (p.id === nodeId) return true;
      stack.push(p.id); // toda página pode ter filha: descer só em pasta deixava o ciclo passar
    }
  }
  return false;
}

interface TreeDrag {
  /** Nó sendo arrastado, ou null. Membro de galho compartilhado não arrasta (o worker recusa). */
  dragId: string | null;
  /** Alvo sob o cursor: `undefined` = nenhum, `null` = a raiz do Caderno. */
  dropId: string | null | undefined;
  placement: WritingDropPlacement;
  canDrop: (targetId: string | null, placement?: WritingDropPlacement) => boolean;
  onStart: (id: string) => void;
  onOver: (targetId: string | null, placement?: WritingDropPlacement) => void;
  onLeave: () => void;
  onDrop: (targetId: string | null, placement?: WritingDropPlacement) => void;
  onEnd: () => void;
}

function InlinePageCreate({
  title,
  pending,
  failed,
  onTitle,
  onCreate,
  onCancel,
  folder = false,
}: {
  folder?: boolean;
  title: string;
  pending: boolean;
  failed: boolean;
  onTitle: (title: string) => void;
  onCreate: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onCreate();
  };
  return (
    <form className="wr-tree-create" onSubmit={submit}>
      <input
        autoFocus
        value={title}
        maxLength={TITLE_MAX}
        placeholder={t(folder ? "writing.folderNamePlaceholder" : "writing.titlePlaceholder")}
        aria-label={t(folder ? "writing.folderNamePlaceholder" : "writing.titlePlaceholder")}
        onChange={(event) => onTitle(normalizeWritingTitle(event.target.value))}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="wr-tree-create-actions">
        <button type="submit" disabled={pending || !title.trim()}>
          {t(folder ? "writing.createFolder" : "writing.createPage")}
        </button>
        <button type="button" disabled={pending} onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
      {failed && <p role="alert">{t("writing.createFailed")}</p>}
    </form>
  );
}

function TreeBranch({
  all,
  parentId,
  roots,
  depth,
  expanded,
  onToggle,
  selectedId,
  onOpenPage,
  onAddInside,
  renderCreate,
  renderMenu,
  drag,
  linkedAreaOf,
}: {
  all: NotePage[];
  parentId: string | null;
  /** Substitui `childrenOf(parentId)` no PRIMEIRO nível. Serve à seção "Compartilhado comigo":
   *  as raízes de galho de outra conta não são filhas de nada meu, mas dali pra baixo a árvore é
   *  a mesma — com caret, "+" e filhas à vista. Antes elas eram botões chapados e o que existia
   *  DENTRO do galho compartilhado não aparecia na coluna. */
  roots?: NotePage[];
  depth: number;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  selectedId: string | null;
  onOpenPage: (id: string) => void;
  /** Cria uma página DENTRO desta. É o que substituiu o "+ pasta". */
  onAddInside: (parentId: string) => void;
  renderCreate: (parentId: string) => ReactNode;
  /** Menu ⋯ da linha (mover/apagar). Mora aqui porque a árvore virou a única navegação. */
  renderMenu: (node: NotePage) => ReactNode;
  drag: TreeDrag;
  linkedAreaOf: (node: NotePage) => { name: string; color: string } | null;
}) {
  const { t } = useTranslation();
  const nodes = roots ?? childrenOf(all, parentId);
  if (nodes.length === 0) return null;

  return (
    <ul className="wr-tree-list" role="group">
      {nodes.map((node) => {
        const kids = childrenOf(all, node.id).length > 0;
        const folder = node.kind === "folder";
        const open = expanded.has(node.id);
        const current = selectedId === node.id;
        const dropping = drag.dropId === node.id && drag.canDrop(node.id, drag.placement);
        const area = linkedAreaOf(node);
        const name = node.title.trim() || t("writing.untitled");

        return (
          <li key={node.id} className="wr-tree-item">
            <div
              className={`wr-tree-row${drag.dragId === node.id ? " dragging" : ""}${dropping ? ` dropping drop-${drag.placement}` : ""}`}
              style={{ "--depth": depth } as CSSProperties}
              // Soltar vale sobre QUALQUER linha: toda página recebe página dentro (é o mesmo
              // que o "+" da linha faz). Aceitar só em pasta deixava metade da árvore inerte.
              onDragOver={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = (e.clientY - rect.top) / Math.max(rect.height, 1);
                const placement: WritingDropPlacement = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "inside";
                if (!drag.canDrop(node.id, placement)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                drag.onOver(node.id, placement);
              }}
              onDragLeave={drag.onLeave}
              onDrop={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = (e.clientY - rect.top) / Math.max(rect.height, 1);
                const placement: WritingDropPlacement = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "inside";
                if (!drag.canDrop(node.id, placement)) return;
                e.preventDefault();
                drag.onDrop(node.id, placement);
              }}
            >
              {kids || folder ? (
                <button
                  type="button"
                  className="wr-tree-caret"
                  aria-expanded={open}
                  aria-label={`${t("writing.togglePages")} · ${name}`}
                  onClick={() => onToggle(node.id)}
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d="m3.5 1.5 3.5 3.5-3.5 3.5" />
                  </svg>
                </button>
              ) : (
                <span className="wr-tree-caret-gap" aria-hidden />
              )}
              <button
                type="button"
                className="wr-tree-name"
                aria-current={current ? "page" : undefined}
                aria-expanded={folder ? open : undefined}
                title={name}
                draggable={drag.dragId === null || drag.dragId === node.id}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  // Firefox só inicia o arrasto se houver dado no dataTransfer.
                  e.dataTransfer.setData("text/plain", node.id);
                  drag.onStart(node.id);
                }}
                onDragEnd={drag.onEnd}
                // Pasta é contêiner: o toque abre e fecha. Página abre o texto.
                onClick={() => (folder ? onToggle(node.id) : onOpenPage(node.id))}
              >
                <span className="wr-tree-icon">{folder ? <FolderGlyph /> : <PageGlyph />}</span>
                <span className="wr-tree-label">{name}</span>
                {/* Página MINHA que tem convidados. Sem esta marca, o que eu divido fica
                    misturado no meio da árvore sem nenhum sinal — e não havia lugar nenhum no app
                    que respondesse "o que aqui é nosso?". Fica na linha, e não numa seção à parte
                    (o caminho do Notion), porque mover a página pra outra seção seria MENTIRA: o
                    apagar cascateia pela árvore real, e ela continua morando dentro da mãe. */}
                {node.shared_role === "owner" && (
                  <span className="wr-tree-shared-mark" title={t("share.sharedMark")}>
                    <span className="eut-sr-only">{t("share.sharedMark")}</span>
                    <PeopleGlyph />
                  </span>
                )}
                {area && <span className="wr-tree-area" style={{ background: area.color }} aria-hidden />}
              </button>
              {/* Criar DENTRO desta página. Substitui o antigo "+ pasta": não existe mais pasta,
                  existe página com página dentro, e é este "+" que faz a hierarquia nascer.
                  Sempre visível (nunca só-no-hover: no toque não há hover). */}
              <button
                type="button"
                className="wr-tree-add"
                aria-label={`${t("writing.newInside")} · ${name}`}
                onClick={() => onAddInside(node.id)}
              >
                <span aria-hidden>+</span>
              </button>
              {renderMenu(node)}
            </div>
            <div className="wr-tree-create-slot" style={{ "--depth": depth + 1 } as CSSProperties}>
              {renderCreate(node.id)}
            </div>
            {/* Sem "nenhuma página dentro": o caret só existe em quem TEM filha, então não há
                mais como abrir um galho vazio e ficar olhando pro buraco. */}
            {folder && open && !kids && (
              <p className="wr-tree-empty-folder" style={{ "--depth": depth + 1 } as CSSProperties}>
                {t("writing.folderEmpty")}
              </p>
            )}
            {kids && open && (
              <TreeBranch
                all={all}
                parentId={node.id}
                depth={depth + 1}
                expanded={expanded}
                onToggle={onToggle}
                selectedId={selectedId}
                onOpenPage={onOpenPage}
                onAddInside={onAddInside}
                renderCreate={renderCreate}
                renderMenu={renderMenu}
                drag={drag}
                linkedAreaOf={linkedAreaOf}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

// -------- árvore fixa

// -------- página --------

export function WritingPage() {
  const firstAction = useFirstAction();
  const { t } = useTranslation();
  const pagesQuery = useNotePages();
  const categoriesQuery = useCategories();
  const { data: me } = useAuth();
  const meId = me?.id ?? null; // a memória de "onde parei" é por conta (a máquina pode ser dividida)
  const create = useCreateNotePage();
  const update = useUpdateNotePage();
  const del = useDeleteNotePage();
  const pins = useWritingPins();
  const { runtime: writingRuntime, state: writingConnection } = useWritingConnection();

  // N17: a página da Área abre a pasta vinculada via /writing?folder=<id> — lemos o search cru
  // (a rota não valida schema) e semeamos o folderId inicial UMA vez; navegar dentro do Caderno
  // segue livre depois.
  const search = useSearch({ strict: false }) as { folder?: string; page?: string };
  const [folderId, setFolderId] = useState<string | null>(() =>
    typeof search.folder === "string" ? search.folder : null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    typeof search.page === "string" ? search.page : null,
  );
  const [query, setQuery] = useState("");
  // Só muda a navegação: o editor continua montado com o mesmo checkpoint e seleção.
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  /** Pastas abertas na árvore. Começa com a cadeia do `?folder=` já aberta (senão a pessoa
   * chega da Área e a árvore não mostra onde ela está). */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** No celular o Caderno é uma PILHA de duas telas: a árvore OU a página aberta — nunca as duas.
   *  Era gaveta atrás de um ☰, e isso produzia dois defeitos ao mesmo tempo: sem página aberta o
   *  painel ficava EM BRANCO com um ☰ solto (queixa do autor, 2026-08-17: "volta pra página
   *  inicial do caderno e fica tudo em blank"), e com página aberta o topo empilhava ☰ + "← Caderno"
   *  + caminho em duas linhas + "salvo" + ⋯ em 390px. Notion, Bear e Apple Notes fazem pilha no
   *  celular pela mesma razão: a árvore é a tela, não um menu escondido atrás de um gesto.
   *  A media query decide COMPONENTE (só um dos dois chega ao DOM), não estilo — ver useMediaQuery. */
  const narrow = useMediaQuery("(max-width: 61.99rem)");
  useEffect(
    () =>
      subscribeWritingHome(() => {
        if (narrow) setSelectedId(null);
      }),
    [narrow],
  );
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null | undefined>(undefined);
  const [dropPlacement, setDropPlacement] = useState<WritingDropPlacement>("inside");
  /** Ordem final já desenhada enquanto os PATCHes de posição terminam. Sem isto, cada resposta
   * intermediária fazia a lista inteira caminhar uma linha por vez. */
  const [orderPreview, setOrderPreview] = useState<Map<string, { parent_id: string | null; position: number }> | null>(
    null,
  );
  const treeScrollRef = useRef<HTMLDivElement>(null);
  const treeScrollTop = useRef(0);
  /** Falha do último "mover" (arrastar ou menu ⋯) — some ao mover de novo. */
  const [moveError, setMoveError] = useState<MoveErrorCode | null>(null);
  const [createParentId, setCreateParentId] = useState<string | null | undefined>(undefined);
  const [createKind, setCreateKind] = useState<"page" | "folder">("page");
  const [createTitle, setCreateTitle] = useState("");
  const [createFailed, setCreateFailed] = useState(false);

  const persistedPages = pagesQuery.data ?? [];
  const all = orderPreview
    ? persistedPages.map((page) => {
        const preview = orderPreview.get(page.id);
        return preview ? { ...page, ...preview } : page;
      })
    : persistedPages;
  const byId = new Map(all.map((p) => [p.id, p] as const));
  const pinnedPages = [...pins.pinnedIds].flatMap((id) => {
    const page = byId.get(id);
    return page ? [page] : [];
  });
  // N17: resolve o vínculo de uma pasta (category_id) na Área correspondente (cor + nome). Só faz
  // sentido nas MINHAS pastas — um galho de outra conta chega sem category_id (o worker o oculta).
  const catById = new Map((categoriesQuery.data ?? []).map((c) => [c.id, c] as const));
  const linkedAreaOf = (node: NotePage): { name: string; color: string } | null => {
    const catId = (node as NotePage & { category_id?: string | null }).category_id;
    if (!catId) return null;
    const cat = catById.get(catId);
    return cat ? { name: cat.name, color: cat.color ?? "var(--accent)" } : null;
  };
  // galhos que outra conta dividiu comigo (a raiz de cada um) → seção "Compartilhado comigo" na raiz
  const sharedRoots = all.filter((p) => p.shared_root);

  // pasta atual pode ter sido apagada (outra aba/sessão) → cai pra raiz sem quebrar
  const currentFolder = folderId ? (byId.get(folderId) ?? null) : null;
  const hereId = currentFolder ? currentFolder.id : null;

  // A raiz de um galho compartilhado carrega o parent_id que tinha na conta do DONO (muitas vezes
  // null) → sem excluí-la, ela apareceria também na MINHA raiz. Ela mora só em "Compartilhado
  // comigo" (shared_root); os descendentes do galho seguem normais dentro dele (não são raiz).

  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;

  // Precisam vir ANTES do return antecipado (abrir uma página, abaixo) — hooks não podem ficar
  // atrás de um return condicional (React #300: "rendered fewer hooks than expected"). O índice
  // é caro (dobra acento de todos os corpos) e só muda quando o servidor responde — nunca a cada
  // tecla. useDeferredValue deixa o campo responder na hora e a lista alcançar um frame depois.
  const index = useMemo(() => buildIndex(all), [all]);
  const deferredQuery = useDeferredValue(query);
  const searching = deferredQuery.trim().length > 0;
  const hits = useMemo(() => (searching ? searchPages(index, deferredQuery) : []), [searching, index, deferredQuery]);

  // A árvore só é útil se ela mostrar ONDE VOCÊ ESTÁ: sempre que a pasta atual ou a página aberta
  // mudam, a cadeia de pastas até lá abre sozinha. Só ABRE — nunca fecha o que a pessoa abriu à
  // mão, senão navegar desfaz o que ela arrumou.
  const anchorId = selected ? (selected.parent_id ?? null) : hereId;
  const anchorChainKey = chainOf(byId, anchorId ? (byId.get(anchorId) ?? null) : null)
    .map((f) => f.id)
    .join("/");
  useEffect(() => {
    if (!anchorChainKey) return;
    const ids = anchorChainKey.split("/");
    setExpanded((prev) => {
      if (ids.every((id) => prev.has(id))) return prev; // nada a abrir: não re-renderiza
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }, [anchorChainKey]);

  // CADERNO VAZIO ABRE ESCREVENDO. Antes havia um cartaz com título, texto e botão, e a pessoa
  // tinha que clicar pra só então poder escrever — três passos entre "quero anotar" e anotar.
  // Agora a primeira página nasce sozinha e o cursor já está nela. Isso não deixa lixo: ESTA
  // página (e só ela) é descartada ao sair se continuar sem título e sem corpo — foi o app que a
  // criou sem pedir, então é o app que limpa.
  //
  // O id fica guardado porque o descarte NÃO pode valer pra mais ninguém. Enquanto a regra era
  // "qualquer página que estava vazia ao abrir", o Caderno comia dado sozinho: criar uma filha
  // dentro de uma página ainda sem título desmontava o editor da mãe, a mãe se apagava, e o
  // DELETE cascateia — a filha recém-criada ia junto (7 páginas viraram 5 num clique). E uma
  // página vazia guardada de propósito (um lugar pra encher depois) evaporava só de ser aberta e
  // fechada. Página que a PESSOA pediu fica, mesmo vazia — como no Notion.
  const semeouPrimeira = useRef(false);
  const semeadaId = useRef<string | null>(null);
  useEffect(() => {
    if (semeouPrimeira.current || create.isError) return;
    if (
      !shouldSeedWritingPage({
        narrow: narrow && !(firstAction?.kind === "note" && !firstAction.createdOn),
        loading: pagesQuery.isLoading,
        pageCount: all.length,
        selectedId,
        pending: create.isPending,
      })
    )
      return;
    semeouPrimeira.current = true;
    create.mutate(
      { kind: "page", parent_id: null, title: "" },
      {
        onSuccess: (res) => {
          semeadaId.current = res.page.id;
          setSelectedId(res.page.id);
        },
        onError: () => {
          semeouPrimeira.current = false;
        },
      },
    );
  }, [narrow, pagesQuery.isLoading, all.length, selectedId, create]);

  // CADERNO COM PÁGINAS ABRE ONDE VOCÊ PAROU (ver ULTIMA_KEY, no topo do arquivo). Roda uma vez,
  // quando a árvore chega. Se veio um `?folder=` na URL (a porta que a Área usa), quem manda é ele.
  const retomou = useRef(false);
  useEffect(() => {
    if (retomou.current || pagesQuery.isLoading || selectedId) return;
    if (all.length === 0) return; // no desktop o semeador cuida; no celular a seleção vazia fica visível
    if (
      !shouldResumeWritingPage({
        narrow: narrow && !(firstAction?.kind === "note" && !firstAction.createdOn),
        folder: typeof search.folder === "string" ? search.folder : null,
        page: typeof search.page === "string" ? search.page : null,
      })
    ) {
      retomou.current = true;
      return;
    }
    retomou.current = true;
    const meus = all.filter((p) => !p.shared_root);
    const guardada = meId ? lerUltimaPagina(meId) : null;
    const alvo =
      (guardada ? meus.find((p) => p.id === guardada) : null) ??
      // guardada apagada (ou primeira visita): a mexida por último é a aposta mais honesta
      [...meus].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    if (alvo) setSelectedId(alvo.id);
  }, [narrow, pagesQuery.isLoading, all, selectedId, meId, search.folder, search.page]);

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const goTo = (id: string | null) => {
    setFolderId(id);
    setSelectedId(null);
  };

  /** Abrir uma página pela árvore NÃO é navegar: a coluna nunca sai da tela, e o contexto
   * acompanha a página aberta pra que o "←" do editor volte pro lugar certo. */
  const openPage = (id: string) => {
    const node = byId.get(id);
    setFolderId(node ? (node.parent_id ?? null) : null);
    setSelectedId(id);
    if (meId) guardarUltimaPagina(meId, id); // é daqui que a próxima visita retoma
  };

  /** Toda criação é PÁGINA. Não existe mais pasta: uma página com página dentro faz o mesmo
   * papel, e a dualidade só confundia — o ícone diferente não dizia nada útil. */
  const createPage = async (parentId: string | null = hereId, open = true, title = "") => {
    if (parentId) setExpanded((prev) => new Set(prev).add(parentId)); // a nova página tem que aparecer
    const res = await create.mutateAsync({ kind: "page", parent_id: parentId, title });
    if (open) openPage(res.page.id);
    return res.page;
  };
  const startPage = (parentId: string | null = hereId) => {
    if (create.isPending) return;
    void createPage(parentId, true, "");
  };
  /** Pasta nasce com nome (o campo em linha) e fica aberta, pronta para receber páginas. */
  const startFolder = (parentId: string | null = null) => {
    if (create.isPending) return;
    setCreateKind("folder");
    setCreateParentId(parentId);
    setCreateTitle("");
    setCreateFailed(false);
  };
  const cancelPage = () => {
    if (create.isPending) return;
    setCreateParentId(undefined);
    setCreateTitle("");
    setCreateFailed(false);
    setCreateKind("page");
  };
  const submitPage = async () => {
    if (createParentId === undefined || !createTitle.trim() || create.isPending) return;
    setCreateFailed(false);
    try {
      if (createKind === "folder") {
        if (createParentId) setExpanded((prev) => new Set(prev).add(createParentId));
        const res = await create.mutateAsync({ kind: "folder", parent_id: createParentId, title: createTitle.trim() });
        setExpanded((prev) => new Set(prev).add(res.page.id));
      } else {
        await createPage(createParentId, true, createTitle.trim());
      }
      setCreateParentId(undefined);
      setCreateTitle("");
      setCreateKind("page");
    } catch {
      setCreateFailed(true);
    }
  };
  const renderCreate = (parentId: string | null) =>
    createParentId === parentId ? (
      <InlinePageCreate
        folder={createKind === "folder"}
        title={createTitle}
        pending={create.isPending}
        failed={createFailed}
        onTitle={setCreateTitle}
        onCreate={() => {
          void submitPage();
        }}
        onCancel={cancelPage}
      />
    ) : null;

  const pageTitles = useMemo(() => Object.fromEntries(all.map((node) => [node.id, node.title])), [all]);

  /** Mover um nó. O erro APARECE (linha no topo da coluna): antes os dois chamadores passavam
   *  `onError: () => {}` e uma falha de mover era silenciosa — a página voltava sozinha pro lugar
   *  de origem no próximo refetch e ninguém sabia por quê. */
  const moveNode = (node: NotePage, parentId: string | null) => {
    setMoveError(null);
    // A página de destino abre sozinha: mover algo pra dentro e não ver onde caiu é perder o item.
    // Vale pros dois caminhos (arrastar e o campo do ⋯) — por isso mora aqui, e não no chamador.
    if (parentId) setExpanded((prev) => new Set(prev).add(parentId));
    update.mutate(
      { id: node.id, parent_id: parentId },
      {
        onError: (e) =>
          setMoveError(
            e instanceof ApiError && (e.message === "circular_move" || e.message === "invalid_parent")
              ? e.message
              : "failed",
          ),
      },
    );
  };

  const reorderNode = async (node: NotePage, direction: -1 | 1) => {
    setMoveError(null);
    const updates = writingPositionUpdates(childrenOf(all, node.parent_id ?? null), node.id, direction);
    if (updates.length === 0) return;
    setOrderPreview(
      new Map(
        updates.flatMap((change) => {
          const page = byId.get(change.id);
          return page ? [[change.id, { parent_id: page.parent_id ?? null, position: change.position }] as const] : [];
        }),
      ),
    );
    try {
      for (const change of updates) await update.mutateAsync(change);
    } catch {
      setMoveError("failed");
    } finally {
      setOrderPreview(null);
    }
  };

  // Arrastar pela linha é o caminho direto: bordas superior/inferior reordenam, centro aninha.
  // O menu ⋯ continua como alternativa de teclado e toque, onde o drag HTML5 não existe.
  // O nó arrastado vive num REF, não só no estado. `dragover` é cancelável e precisa decidir na
  // hora se aceita o alvo; lendo estado, o primeiro evento roda com o closure de antes do
  // re-render e recusa um destino válido. O estado espelha o ref só pro visual (opacidade/realce).
  const draggedRef = useRef<string | null>(null);
  const canDrop = (targetId: string | null, placement: WritingDropPlacement = "inside"): boolean => {
    const node = draggedRef.current ? (byId.get(draggedRef.current) ?? null) : null;
    if (!node) return false;
    if (targetId === null) return (node.parent_id ?? null) !== null;
    if (node.id === targetId) return false;
    if (placement === "inside" && (node.parent_id ?? null) === targetId) return false;
    if (targetId !== null && isSelfOrDescendant(all, node.id, targetId)) return false;
    return true;
  };
  const treeDrag: TreeDrag = {
    dragId,
    dropId,
    placement: dropPlacement,
    canDrop,
    onStart: (id) => {
      draggedRef.current = id;
      setDragId(id);
    },
    onOver: (id, placement = "inside") => {
      setDropId(id);
      setDropPlacement(placement);
    },
    onLeave: () => setDropId(undefined),
    onEnd: () => {
      draggedRef.current = null;
      setDragId(null);
      setDropId(undefined);
    },
    onDrop: (targetId, placement = "inside") => {
      const node = draggedRef.current ? (byId.get(draggedRef.current) ?? null) : null;
      const ok = canDrop(targetId, placement);
      draggedRef.current = null;
      setDragId(null);
      setDropId(undefined);
      if (!node || !ok) return;
      if (targetId === null) {
        moveNode(node, null);
        return;
      }
      const updates = writingDropUpdates(all, node.id, targetId, placement);
      if (updates.length === 0) return;
      if (placement === "inside") setExpanded((prev) => new Set(prev).add(targetId));
      setMoveError(null);
      setOrderPreview(
        new Map(
          updates.flatMap((change) => {
            const page = byId.get(change.id);
            if (!page) return [];
            return [
              [
                change.id,
                {
                  parent_id: change.parent_id === undefined ? (page.parent_id ?? null) : change.parent_id,
                  position: change.position,
                },
              ] as const,
            ];
          }),
        ),
      );
      void (async () => {
        try {
          for (const change of updates) await update.mutateAsync(change);
        } catch {
          setMoveError("failed");
        } finally {
          setOrderPreview(null);
        }
      })();
    },
  };

  /** Arrasto DESLIGADO. A seção "Compartilhado comigo" reusa a mesma árvore, mas a estrutura de lá
   *  é da conta de origem: o worker responde 403 a mover/reordenar de convidado, então nem começa. */
  const semDrag: TreeDrag = {
    dragId: null,
    dropId: undefined,
    placement: "inside",
    canDrop: () => false,
    onStart: () => {},
    onOver: () => {},
    onLeave: () => {},
    onDrop: () => {},
    onEnd: () => {},
  };

  /** O ⋯ de uma linha da árvore — o mesmo nas duas seções.
   *
   *  Num galho de OUTRA conta eu não movo nem apago o que é do dono (403 mudo). Mas a página que
   *  EU criei ali dentro (shared_mine, migrations/0042) é minha escrita: sem a lixeira, criar por
   *  engano no caderno dividido virava um item que só o outro conseguia tirar. Enquanto ela tiver
   *  filhas, a lixeira some — o DELETE cascateia, e o que caiu dentro pode ser do dono. */
  const renderRowMenu = (node: NotePage): ReactNode => {
    const alheio = node.shared_role === "member";
    const podeApagar = !alheio || (node.shared_mine === true && countInside(all, node.id) === 0);
    const siblings = childrenOf(all, node.parent_id ?? null);
    const siblingIndex = siblings.findIndex((page) => page.id === node.id);
    return (
      <TreeRowMenu
        node={node}
        all={all}
        allowMove={!alheio}
        allowDelete={podeApagar}
        pinned={pins.isPinned(node.id)}
        canMoveUp={!alheio && siblingIndex > 0}
        canMoveDown={!alheio && siblingIndex >= 0 && siblingIndex < siblings.length - 1}
        onTogglePin={() => pins.toggle(node.id)}
        onMoveUp={() => {
          void reorderNode(node, -1);
        }}
        onMoveDown={() => {
          void reorderNode(node, 1);
        }}
        onMove={(parentId) => moveNode(node, parentId)}
        onDelete={() => {
          if (selectedId === node.id) setSelectedId(null);
          del.mutate(node.id);
        }}
      />
    );
  };

  // Tamanho do caderno inteiro: é o número que decide se a busca da coluna aparece.
  // Galho de outra conta não conta — ele mora na seção própria de compartilhados.
  const pageCount = all.filter((p) => !p.shared_root).length;

  // "+ página" SEMPRE visível (CRITERIOS §2.5, TRAVADO): criar nunca vive atrás de gestão —
  // mover/apagar moram no menu ⋯ de cada linha. Regras de Tela §3: criação é botão-fantasma
  // TRACEJADO de largura cheia (nunca "+ texto" pelado).

  // Toda linha da árvore abre no editor — inclusive as linhas antigas que nasceram `folder`.
  // Enquanto isto exigia kind === "page", clicar numa pasta antiga selecionava a linha e deixava
  // o painel da direita VAZIO: um clique que não fazia nada.
  const openPageNode = selected;
  const editorHome = openPageNode?.parent_id ? (byId.get(openPageNode.parent_id) ?? null) : null;

  // Celular: uma tela de cada vez. Sem página aberta a ÁRVORE é a tela (era um branco com ☰);
  // com página aberta o editor toma a tela inteira e o "←" volta pra árvore.
  const mostraArvore = !narrow || !openPageNode;
  const mostraPainel = !narrow || !!openPageNode;
  const treeHidden = !narrow && !!openPageNode && treeCollapsed;
  useLayoutEffect(() => {
    if (mostraArvore && treeScrollRef.current) treeScrollRef.current.scrollTop = treeScrollTop.current;
  }, [mostraArvore]);

  return (
    // A árvore pode ser recolhida sem desmontar o editor nem perder sua seleção.
    // No celular, árvore e editor continuam sendo telas sucessivas.
    <div
      className={`eut-writing wr-shell ${styles.page}`}
      data-narrow={narrow ? "sim" : "nao"}
      data-tree-hidden={treeHidden}
    >
      <WritingSyncStatus runtime={writingRuntime} state={writingConnection} />
      {mostraArvore && (
        <aside id="writing-navigation" className="wr-tree-col" aria-label={t("writing.tree")} hidden={treeHidden}>
          {/* A casca da coluna é quem desenha a régua vertical e vai do topo ao pé do conteúdo; este
            miolo é quem GRUDA na rolagem (sticky) e rola por dentro. Eram a mesma div, e por isso a
            régua terminava junto com a última linha da árvore — um traço curto no meio do nada. */}
          <div className="wr-tree-inner">
            {/* Busca do caderno INTEIRO. Mora na coluna porque é navegação: achar e abrir, sem sair
              do que está aberto à direita. Só aparece quando há caderno o bastante pra procurar. */}
            {!pagesQuery.isLoading && pageCount >= 6 && (
              <div className="wr-tree-search">
                <input
                  type="search"
                  className="wr-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("writing.searchPlaceholder")}
                  aria-label={t("writing.search")}
                />
              </div>
            )}

            {/* Falha de mover não pode ser silenciosa: o nó fica onde estava e a linha diz por quê. */}
            {moveError && (
              <p className="wr-move-error" role="alert">
                {t(`writing.moveError.${moveError}`)}
              </p>
            )}

            <div
              className="wr-tree-scroll"
              ref={treeScrollRef}
              onScroll={(event) => {
                treeScrollTop.current = event.currentTarget.scrollTop;
              }}
            >
              {searching ? (
                hits.length === 0 ? (
                  <p className="wr-search-none">{t("writing.searchNone")}</p>
                ) : (
                  <div className="wr-tree-hits">
                    {hits.map((hit) => {
                      const node = byId.get(hit.id);
                      if (!node) return null;
                      return (
                        <button
                          key={hit.id}
                          type="button"
                          className="wr-tree-hit"
                          onClick={() => {
                            setQuery("");
                            openPage(node.id);
                          }}
                        >
                          <span className="wr-tree-hit-title" title={node.title.trim() || t("writing.untitled")}>
                            {node.title.trim() || t("writing.untitled")}
                          </span>
                          {hit.snippet && (
                            <span className="wr-tree-hit-snippet">
                              {hit.snippet.slice(0, hit.at)}
                              <mark>{hit.snippet.slice(hit.at, hit.at + hit.len)}</mark>
                              {hit.snippet.slice(hit.at + hit.len)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )
              ) : (
                <>
                  {/* A cabeça é só o nome e o alvo de soltar. Criar vive numa linha leve dentro da
                    árvore: o gesto lê como "adicionar uma página", não como uma bolha de ação. */}
                  <div className="wr-tree-roothead">
                    <button
                      type="button"
                      className={`wr-tree-root${dropId === null && canDrop(null) ? " dropping" : ""}`}
                      aria-current={!currentFolder && !selectedId ? "page" : undefined}
                      onClick={() => goTo(null)}
                      onDragOver={(e) => {
                        if (!canDrop(null)) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        setDropId(null);
                      }}
                      onDragLeave={() => setDropId(undefined)}
                      onDrop={(e) => {
                        if (!canDrop(null)) return;
                        e.preventDefault();
                        treeDrag.onDrop(null);
                      }}
                    >
                      {t("writing.title")}
                    </button>
                  </div>

                  <div className="wr-tree-new">
                    <button type="button" className="wr-tree-new-page" onClick={() => startPage(null)}>
                      <span aria-hidden>+</span>
                      {t("writing.newPage")}
                    </button>
                    <button
                      type="button"
                      className="wr-tree-new-page"
                      aria-expanded={createKind === "folder" && createParentId === null}
                      onClick={() => startFolder(null)}
                    >
                      <span aria-hidden>+</span>
                      {t("writing.newFolder")}
                    </button>
                  </div>
                  {renderCreate(null)}

                  {pinnedPages.length > 0 && (
                    <section className="wr-tree-pinned" aria-label={t("writing.pinned")}>
                      <p className="wr-tree-pinned-head">{t("writing.pinned")}</p>
                      {pinnedPages.map((page) => {
                        const name = page.title.trim() || t("writing.untitled");
                        return (
                          <div key={page.id} className="wr-tree-pinned-row">
                            <button
                              type="button"
                              className="wr-tree-pinned-open"
                              title={name}
                              onClick={() => openPage(page.id)}
                            >
                              <span className="wr-tree-icon">
                                <PageGlyph />
                              </span>
                              <span className="wr-tree-label">{name}</span>
                            </button>
                            <button
                              type="button"
                              className="wr-tree-pinned-remove"
                              aria-label={`${t("writing.unpin")} · ${name}`}
                              title={t("writing.unpin")}
                              onClick={() => pins.toggle(page.id)}
                            >
                              <span aria-hidden>×</span>
                            </button>
                          </div>
                        );
                      })}
                    </section>
                  )}

                  <TreeBranch
                    all={all}
                    parentId={null}
                    depth={0}
                    expanded={expanded}
                    onToggle={toggleExpanded}
                    selectedId={selectedId}
                    onOpenPage={openPage}
                    onAddInside={startPage}
                    renderCreate={renderCreate}
                    renderMenu={renderRowMenu}
                    drag={treeDrag}
                    linkedAreaOf={linkedAreaOf}
                  />

                  {/* Galhos que outra conta dividiu comigo: seção própria, fora da minha árvore (#6).
                    Agora é ÁRVORE de verdade, não uma lista de botões chapados: o que existe dentro
                    do galho compartilhado (inclusive o que o próprio convidado cria ali) só era
                    alcançável abrindo a raiz e adivinhando. Não entram no arrastar — a estrutura
                    deles é da conta de origem. */}
                  {sharedRoots.length > 0 && (
                    <div className="wr-tree-shared">
                      <p className="wr-tree-shared-head">{t("noteShare.sharedWithMe")}</p>
                      <TreeBranch
                        all={all}
                        parentId={null}
                        roots={sharedRoots}
                        depth={0}
                        expanded={expanded}
                        onToggle={toggleExpanded}
                        selectedId={selectedId}
                        onOpenPage={openPage}
                        onAddInside={startPage}
                        renderCreate={renderCreate}
                        renderMenu={renderRowMenu}
                        drag={semDrag}
                        linkedAreaOf={() => null}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>
      )}

      {mostraPainel && (
        <div className="wr-pane">
          <FirstActionGuide kind="note" />
          {openPageNode ? (
            <PageEditor
              key={openPageNode.id}
              page={openPageNode}
              crumbs={chainOf(byId, editorHome)}
              insideCount={countInside(all, openPageNode.id)}
              // Só a página semeada pelo app é descartável — e nem ela, se já tiver algo dentro
              // (o DELETE cascateia: descartar a mãe levaria as filhas junto).
              discardIfEmpty={openPageNode.id === semeadaId.current && countInside(all, openPageNode.id) === 0}
              // No celular o "←" volta pra ÁRVORE (é de onde se veio, e é a tela anterior da pilha).
              // No desktop ele continua subindo um nível.
              onBack={() => {
                if (narrow) setSelectedId(null);
                else if (openPageNode.parent_id) openPage(openPageNode.parent_id);
                else goTo(null);
              }}
              backDest={narrow ? t("writing.title") : undefined}
              narrow={narrow}
              navigationControl={
                !narrow && (
                  <button
                    type="button"
                    className={styles.navigationToggle}
                    aria-expanded={!treeHidden}
                    aria-controls="writing-navigation"
                    title={
                      treeHidden
                        ? t("writing.showPages", "Mostrar páginas")
                        : t("writing.hidePages", "Recolher páginas")
                    }
                    aria-label={
                      treeHidden
                        ? t("writing.showPages", "Mostrar páginas")
                        : t("writing.hidePages", "Recolher páginas")
                    }
                    onClick={() => setTreeCollapsed((collapsed) => !collapsed)}
                  >
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      aria-hidden="true"
                    >
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <path d="M9 4v16" />
                    </svg>
                    {t("writing.pages", "Páginas")}
                  </button>
                )
              }
              onGo={(id) => {
                if (id) openPage(id);
                else goTo(null);
              }}
              onOpenPage={openPage}
              onCreatePage={() => createPage(openPageNode.id, false)}
              pageTitles={pageTitles}
            />
          ) : (
            // No desktop, o espaço de escrita também oferece um começo quando não há seleção.
            // No celular, sem página aberta, quem ocupa a tela é a árvore.
            <div className={`wr-pane-idle ${styles.empty}`}>
              <h1>{t("writing.title")}</h1>
              <p>{t("writing.choosePage", "Escolha uma página ou comece uma nova.")}</p>
              <button
                type="button"
                className={styles.newPage}
                disabled={create.isPending}
                onClick={() => startPage(null)}
              >
                <span aria-hidden="true">+</span> {t("writing.newPage")}
              </button>
              {create.isError && (
                <div role="alert">
                  <p>{t("first.saveError")}</p>
                  <button type="button" onClick={() => create.reset()}>
                    {t("common.retry")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
