// src/features/writing/Editor.tsx — a superfície de escrita.
//
// NÃO existe "modo edição" e "modo leitura". Nenhum editor decente tem isso — Word, Docs, Notion,
// Bear, Craft: em todos você clica no texto e escreve, e a formatação aparece ali, formatada.
//
// FASE 1 (2026-08-18): trocou de contentEditable+execCommand pro Tiptap/ProseMirror. A Fase 0
// consertou quatro classes de bug (título que não formatava, citação que só adicionava, Ctrl+Z
// errado, texto colado grudando) e todas vinham do MESMO lugar: com execCommand, o NAVEGADOR
// decide que estrutura o DOM vai ter (um `<div>` em vez de `<p>` ao sair de um título; um `<p>`
// aninhado dentro de outro `<p>` ao colar; um `<li>` sem o atributo que a gente esperava), e a
// gente corria atrás corrigindo caso a caso. No Tiptap é o SCHEMA (tiptapSchema.ts) que decide o
// que é estrutura válida — o resto simplesmente não entra. Enter numa lista, Tab pra indentar,
// clique no quadradinho da tarefa, Ctrl+B/Ctrl+I, "# "/"- "/"> " no início da linha: tudo isso já
// vem de graça das extensões (StarterKit + TaskList/TaskItem), sem uma linha nossa — o código que
// sobra aqui é só o que É produto (o paste que interpreta markdown de propósito, a bolha).
//
// O `body` continua markdown: a ponte é markdown → Block[] (richtext.ts, já existia) → doc do
// Tiptap (tiptapBridge.ts) e de volta. NENHUM dialeto novo — blocksToMd/mdToBlocks continuam
// sendo a única verdade de como o texto vira string. Cifra, compartilhamento e busca não mudam.
//
// SEM BARRA DE FERRAMENTAS PARADA (2026-08-15, mantido). A formatação aparece de duas maneiras,
// as duas só quando alguém precisa dela:
//   1. SELECIONOU texto → uma bolha aparece grudada na seleção e some quando ela some.
//   2. DIGITOU o atalho no começo da linha → "# ", "- ", "[] ", "> " e "1. " viram o bloco na hora.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useEditor, EditorContent, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Fragment, Slice } from "@tiptap/pm/model";
import Placeholder from "@tiptap/extension-placeholder";
import { mdToBlocks, blocksToMd } from "./richtext";
import { blocksToTiptapDoc, clipboardHtmlToTiptapDoc, tiptapDocToBlocks } from "./tiptapBridge";
import { TIPTAP_EXTENSIONS } from "./tiptapSchema";
import { PageGlyph } from "./PageGlyph";
import type { JSONContent } from "@tiptap/core";

export function Editor({
  markdown,
  onChange,
  placeholder,
  readOnly = false,
  ariaLabel,
  editorRef,
  onCreatePage,
  onOpenPage,
  pageTitles = {},
  onUploadImage,
}: {
  markdown: string;
  onChange: (md: string) => void;
  placeholder: string;
  readOnly?: boolean;
  ariaLabel: string;
  editorRef?: { current: HTMLElement | null };
  /** Cria uma filha da página que contém este editor. A inserção do bloco continua aqui porque
   * só o ProseMirror sabe a posição exata do cursor. */
  onCreatePage?: () => Promise<{ id: string }>;
  onOpenPage?: (id: string) => void;
  /** A referência gravada tem só id; o rótulo vem da árvore atual e acompanha renomeações. */
  pageTitles?: Record<string, string>;
  /** Sobe uma imagem privada para a página e devolve o id que vai no corpo (CONTRACTS §20). */
  onUploadImage?: (file: File) => Promise<{ id: string }>;
}) {
  const { t } = useTranslation();
  // O markdown que ESTE editor gerou por último. Enquanto a pessoa digita, o pai devolve o mesmo
  // texto de volta como prop; sem esta guarda, a gente remontaria o documento a cada tecla e o
  // cursor pularia pro começo — o mesmo bug clássico de "componente controlado" que existia com
  // contentEditable, só que aqui quem sofreria era `setContent`.
  const mine = useRef(markdown);
  // Ligado pelo Ctrl/Cmd+Shift+V no keydown, lido e desligado pelo handlePaste logo em seguida —
  // os dois eventos do MESMO gesto de colar, então não precisa sobreviver além disso.
  const plainPasteRef = useRef(false);
  // O editor é criado UMA vez (deps `[]` no useEditor abaixo) — recriá-lo a cada mudança de prop
  // jogaria fora cursor, seleção e histórico de undo a cada tecla do título. Mas duas props MUDAM
  // em vida: `ariaLabel` acompanha o título que a pessoa está digitando, e `placeholder` muda ao
  // trocar o idioma. Sem estes refs elas congelariam no valor da montagem (regressão: antes eram
  // props de React comuns, atualizavam sozinhas). Lidos por closure, sempre no valor atual.
  const ariaLabelRef = useRef(ariaLabel);
  ariaLabelRef.current = ariaLabel;
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const createPageRef = useRef(onCreatePage);
  createPageRef.current = onCreatePage;
  const openPageRef = useRef(onOpenPage);
  openPageRef.current = onOpenPage;
  const [slashMenu, setSlashMenu] = useState<{ from: number; to: number; left: number; top: number } | null>(null);
  const [slashCreating, setSlashCreating] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [slashError, setSlashError] = useState("");
  const slashMenuRef = useRef<typeof slashMenu>(null);
  slashMenuRef.current = slashMenu;
  const menuRef = useRef<HTMLDivElement>(null);
  const showSlashMenuRef = useRef<
    ((from: number, to: number, coords: { left: number; top: number; bottom: number }) => void) | null
  >(null);
  const closeSlashMenuRef = useRef<(() => void) | null>(null);
  showSlashMenuRef.current = (from, to, coords) => {
    const menuWidth = Math.min(288, window.innerWidth - 32);
    const menuHeight = 252;
    const left = Math.max(16, Math.min(coords.left, window.innerWidth - menuWidth - 16));
    const below = coords.bottom + 6;
    const top = Math.max(16, below + menuHeight > window.innerHeight ? coords.top - menuHeight - 6 : below);
    setSlashError("");
    setSlashMenu({ from, to, left, top });
  };
  closeSlashMenuRef.current = () => setSlashMenu(null);

  const editor = useEditor(
    {
      extensions: [
        ...TIPTAP_EXTENSIONS,
        // `showOnlyCurrent` (padrão da extensão): mostra só no bloco onde o CURSOR está, se ele
        // estiver vazio — não em todo <p> vazio do documento. "Escreva aqui" repetido em três
        // linhas em branco seria ruído, não ajuda. Função, não string: assim o texto acompanha uma
        // troca de idioma sem precisar recriar o editor (ver placeholderRef).
        Placeholder.configure({ placeholder: () => placeholderRef.current, showOnlyWhenEditable: true }),
      ],
      content: blocksToTiptapDoc(mdToBlocks(markdown)),
      editable: !readOnly,
      editorProps: {
        attributes: {
          class: `wr-doc${readOnly ? " wr-doc-static" : ""}`,
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": ariaLabel,
          spellcheck: "true",
        },
        // Ctrl/Cmd+Shift+V — "colar sem formatação" (o mesmo atalho do Docs/Sheets). NÃO consome o
        // evento (`return false`): deixa o navegador colar do jeito normal dele, e o `handlePaste`
        // abaixo (que já intercepta TODO paste) decide com esta flag se interpreta "**"/"#"/"-"
        // como marcação ou trata como texto cru. Interceptar aqui e ler
        // `navigator.clipboard.readText()` pediria permissão de clipboard à parte — deixar o evento
        // nativo seguir evita isso.
        handleKeyDown: (_view, event) => {
          const mod = event.metaKey || event.ctrlKey;
          if (mod && event.shiftKey && event.key.toLowerCase() === "v") plainPasteRef.current = true;
          if (event.key === "Escape" && slashMenuRef.current) {
            closeSlashMenuRef.current?.();
            return true;
          }
          const ref = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-page-ref]");
          if (ref && (event.key === "Enter" || event.key === " ")) {
            const pageId = ref.dataset.pageRef;
            if (pageId) openPageRef.current?.(pageId);
            return true;
          }
          return false;
        },
        // Colagem comum prioriza o HTML ESTRUTURAL do clipboard: é assim que Notion/Docs dizem que
        // algo é título ou lista. O conversor aceita só o schema do Caderno e descarta fonte, cor,
        // scripts e atributos do aplicativo de origem. Sem HTML, o texto passa pelo parser markdown.
        // Ctrl/Cmd+Shift+V continua literal. Bloco único de parágrafo vira só nós inline para poder
        // continuar a linha atual; múltiplos blocos pousam como irmãos.
        handlePaste: (view, event) => {
          // A flag zera AQUI, antes de qualquer saída: o Ctrl+Shift+V a liga no keydown, e se o
          // colar não trouxer texto (clipboard vazio, só imagem) uma saída antecipada a deixaria
          // ligada — o PRÓXIMO Ctrl+V comum, minutos depois, viria sem formatação sem motivo.
          const plain = plainPasteRef.current;
          plainPasteRef.current = false;

          const text = event.clipboardData?.getData("text/plain");
          if (!text) return false;
          event.preventDefault();

          const html = plain ? "" : (event.clipboardData?.getData("text/html") ?? "");
          const doc = plain
            ? plainTextTiptapDoc(text)
            : html
              ? clipboardHtmlToTiptapDoc(html, view.dom.ownerDocument)
              : blocksToTiptapDoc(mdToBlocks(text));
          const nodes = doc.content ?? [];
          const soUmParagrafo = nodes.length === 1 && nodes[0]!.type === "paragraph";
          const jsonParaInserir = soUmParagrafo ? (nodes[0]!.content ?? []) : nodes;
          if (!jsonParaInserir.length) return true; // colou branco: não faz nada, mas o evento foi tratado

          const fragment = Fragment.fromJSON(view.state.schema, jsonParaInserir);
          const tr = view.state.tr.replaceSelection(new Slice(fragment, 0, 0));
          view.dispatch(tr.scrollIntoView());
          return true;
        },
      },
      onUpdate: ({ editor: ed }) => {
        // O `handleTextInput` do ProseMirror não é disparado por todos os teclados móveis e métodos
        // de composição. Detectar a linha logo depois da transação cobre teclado físico, virtual e
        // automação do navegador. O `/` fica visível como no Notion e o comando escolhido o substitui.
        const selection = ed.state.selection;
        const parent = selection.$from.parent;
        if (parent.type.name === "paragraph" && parent.textContent === "/" && selection.$from.parentOffset === 1) {
          const to = selection.from;
          showSlashMenuRef.current?.(to - 1, to, ed.view.coordsAtPos(to));
        } else if (slashMenuRef.current) {
          closeSlashMenuRef.current?.();
        }
        const md = blocksToMd(tiptapDocToBlocks(ed.getJSON()));
        // Nem toda transação do ProseMirror é uma edição do TEXTO — extensão que ajusta a estrutura
        // (o `trailingNode`, já desligado; uma futura) dispara `onUpdate` sem mudar uma letra. Avisar
        // o pai mesmo assim agendaria um salvamento, e o `updated_at` subiria: a página apareceria em
        // "as mexidas por último" sem ninguém ter escrito nada. Se o markdown é o mesmo, não houve
        // edição — e o guarda vale pro futuro, não só pro caso já corrigido.
        if (md === mine.current) return;
        mine.current = md;
        onChange(md);
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [],
  ); // extensões e handlers são fixos por instância; markdown/readOnly entram via os effects abaixo

  // (re)monta o documento só quando o markdown vem DE FORA (trocou de página, chegou do
  // servidor) — mesma guarda de antes, agora comparando contra `mine.current`.
  useEffect(() => {
    if (!editor || markdown === mine.current) return;
    mine.current = markdown;
    editor.commands.setContent(blocksToTiptapDoc(mdToBlocks(markdown)), { emitUpdate: false });
  }, [markdown, editor]);

  // O segundo argumento (`emitUpdate`) é `true` por padrão no Tiptap — e este efeito roda na
  // MONTAGEM. Sem o `false`, abrir uma página disparava um `onUpdate` sem ninguém ter digitado:
  // o autosave gravava, o `updated_at` subia e a página pulava pro topo dos recentes por ter
  // sido só LIDA. Trocar quem pode editar não muda o documento; nunca deve contar como edição.
  useEffect(() => {
    editor?.setEditable(!readOnly, false);
  }, [readOnly, editor]);

  // O nome acessível da superfície é o TÍTULO da página, e ele muda enquanto a pessoa digita.
  // Escrito direto no nó (e não via `setOptions`) porque é um atributo de DOM, não estado do
  // documento: assim não custa uma transação do ProseMirror a cada tecla do título.
  useEffect(() => {
    editor?.view.dom.setAttribute("aria-label", ariaLabel);
  }, [ariaLabel, editor]);

  // O node salvo não leva o título, só o id. Atualizar este pedaço de DOM é apresentação local,
  // sem transação e sem autosave: trocar o nome de uma filha já atualiza o bloco da mãe aberta.
  // Também a cada atualização: um bloco recriado (desfazer, colar, inserir) nasce com o rótulo
  // fixo do schema e precisa do título e do idioma de novo.
  useEffect(() => {
    if (!editor) return;
    const label = () =>
      editor.view.dom.querySelectorAll<HTMLElement>("[data-page-ref]").forEach((node) => {
        const title = pageTitles[node.dataset.pageRef ?? ""];
        const text = node.querySelector<HTMLElement>(".wr-page-ref-label");
        if (text) text.textContent = title?.trim() || t("writing.untitled");
        node.setAttribute("aria-label", title?.trim() || t("writing.untitled"));
      });
    label();
    editor.on("update", label);
    return () => {
      editor.off("update", label);
    };
  }, [editor, pageTitles, t]);

  useEffect(() => {
    if (slashMenu) menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [slashMenu]);

  // O título usa Enter como atalho para entrar no corpo. Expor o nó real mantém o foco no editor
  // ProseMirror, sem depender de seletor global ou de uma segunda superfície editável.
  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = editor?.view.dom ?? null;
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef]);

  // Estado das marcas na posição do cursor — pra bolha mostrar o que já está ligado. Só isto (e
  // não a leitura de estado a cada render) é o que faz a bolha reagir: `useEditorState` assina as
  // transações do editor e só re-renderiza quando o resultado do seletor muda de verdade.
  const marks = useEditorState({
    editor,
    selector: ({ editor: ed }) =>
      ed
        ? {
            bold: ed.isActive("bold"),
            em: ed.isActive("italic"),
            strike: ed.isActive("strike"),
            h2: ed.isActive("heading", { level: 2 }),
            ul: ed.isActive("bulletList"),
            task: ed.isActive("taskList"),
            quote: ed.isActive("blockquote"),
          }
        : null,
  });

  if (!editor || !marks) return null;

  // Imagem: reduz no aparelho, sobe para a página e entra no lugar do '/' como um bloco só com o id.
  const insertImage = async (file: File) => {
    if (!editor || !slashMenu || !onUploadImage) return;
    const range = { from: slashMenu.from, to: slashMenu.to };
    setImageBusy(true);
    setSlashError("");
    try {
      const { id } = await onUploadImage(file);
      setSlashMenu(null);
      editor
        .chain()
        .focus()
        .insertContentAt(range, [{ type: "noteImage", attrs: { imageId: id } }, { type: "paragraph" }])
        .run();
    } catch (error) {
      setSlashError(
        t(
          error instanceof Error && error.message === "quota_exceeded"
            ? "writing.imageQuota"
            : error instanceof Error && error.message === "too_large"
              ? "writing.imageTooLarge"
              : "writing.notSaved",
        ),
      );
    } finally {
      setImageBusy(false);
    }
  };

  const insertPageReference = async () => {
    if (!slashMenu || !createPageRef.current || slashCreating) return;
    const range = { from: slashMenu.from, to: slashMenu.to };
    setSlashCreating(true);
    setSlashError("");
    try {
      const page = await createPageRef.current();
      setSlashMenu(null);
      // O bloco ocupa a linha que recebeu '/', e o parágrafo seguinte devolve um lugar natural
      // para continuar escrevendo. A página nasce na árvore e na mãe no mesmo gesto.
      editor
        .chain()
        .focus()
        .insertContentAt(range, [{ type: "pageReference", attrs: { pageId: page.id } }, { type: "paragraph" }])
        .run();
    } catch {
      // O comando e o menu permanecem no lugar: a pessoa pode tentar novamente sem perder o ponto.
      setSlashError(t("writing.notSaved"));
    } finally {
      setSlashCreating(false);
    }
  };

  const runSlashCommand = (command: () => void) => {
    if (!slashMenu) return;
    const range = { from: slashMenu.from, to: slashMenu.to };
    const position = range.from;
    setSlashMenu(null);
    editor.chain().focus().deleteRange(range).setTextSelection(position).run();
    command();
  };

  // Glifos, não palavras: a bolha fica do tamanho de uma frase e não de um formulário. B/I/H são
  // convenção universal (Notion, Medium, Craft, Docs); lista, tarefa e citação viram traço.
  const TOOLS = [
    {
      id: "bold",
      on: marks.bold,
      label: t("writing.mdBold"),
      run: () => editor.chain().focus().toggleBold().run(),
      cls: "wr-bb-bold",
      glyph: "B",
    },
    {
      id: "em",
      on: marks.em,
      label: t("writing.mdItalic"),
      run: () => editor.chain().focus().toggleItalic().run(),
      cls: "wr-bb-em",
      glyph: "I",
    },
    {
      id: "strike",
      on: marks.strike,
      label: t("writing.mdStrike"),
      run: () => editor.chain().focus().toggleStrike().run(),
      cls: "wr-bb-strike",
      glyph: "S",
    },
    {
      id: "h2",
      on: marks.h2,
      label: t("writing.mdHeading"),
      run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
      cls: "wr-bb-h",
      glyph: "H",
    },
    {
      id: "ul",
      on: marks.ul,
      label: t("writing.mdList"),
      run: () => editor.chain().focus().toggleBulletList().run(),
      cls: "",
      glyph: <IconList />,
    },
    {
      id: "task",
      on: marks.task,
      label: t("writing.mdTask"),
      run: () => editor.chain().focus().toggleTaskList().run(),
      cls: "",
      glyph: <IconTask />,
    },
    {
      id: "quote",
      on: marks.quote,
      label: t("writing.mdQuote"),
      run: () => editor.chain().focus().toggleBlockquote().run(),
      cls: "",
      glyph: <IconQuote />,
    },
  ];

  return (
    <div
      className="wr-doc-wrap"
      onClick={(event) => {
        const ref = (event.target as HTMLElement).closest<HTMLElement>("[data-page-ref]");
        const pageId = ref?.dataset.pageRef;
        if (!pageId) return;
        event.preventDefault();
        openPageRef.current?.(pageId);
      }}
    >
      {!readOnly && (
        // O BubbleMenu decide sozinho quando aparecer (seleção não-colapsada dentro do editor) e
        // onde — é o mesmo comportamento de antes, só que a posição e o show/hide são resolvidos
        // pela extensão em vez de um listener de `selectionchange` escrito à mão.
        // `shift` com folga: sem o `padding`, numa seleção no começo da linha de um celular a
        // bolha para EXATAMENTE em x=0, colada na borda de vidro da tela. Cabe, mas não respira —
        // e a régua desta tela é "bater o olho, confortável". 8px é o mesmo respiro das bordas do
        // resto do app.
        <BubbleMenu
          editor={editor}
          className="wr-bubble"
          role="toolbar"
          aria-label={t("writing.toolbar")}
          options={{ shift: { padding: 8 }, flip: { padding: 8 } }}
        >
          {TOOLS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              className={`wr-bubble-btn ${tool.cls}`}
              aria-pressed={tool.on}
              title={tool.label}
              aria-label={tool.label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={tool.run}
            >
              {tool.glyph}
            </button>
          ))}
        </BubbleMenu>
      )}
      <EditorContent editor={editor} />
      {slashMenu && (
        <div
          ref={menuRef}
          className="wr-slash-menu"
          role="menu"
          aria-label={t("writing.slashMenu")}
          style={{ left: slashMenu.left, top: slashMenu.top }}
        >
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            disabled={slashCreating}
            onClick={() => {
              void insertPageReference();
            }}
          >
            <span className="wr-slash-icon" aria-hidden>
              <PageGlyph />
            </span>
            <span>
              <strong>{slashCreating ? t("writing.saving") : t("writing.slashPage")}</strong>
              <small>{t("writing.slashPageHint")}</small>
            </span>
          </button>
          {slashError && (
            <p className="wr-slash-error" role="alert">
              {slashError}
            </p>
          )}
          {onUploadImage && (
            <label className="wr-slash-item" role="menuitem" data-busy={imageBusy ? "1" : "0"}>
              <span className="wr-slash-icon" aria-hidden>
                ▣
              </span>
              <span>
                <strong>{imageBusy ? t("writing.saving") : t("writing.slashImage")}</strong>
                <small>{t("writing.slashImageHint")}</small>
              </span>
              <input
                type="file"
                accept="image/*"
                className="wr-file-input"
                disabled={imageBusy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void insertImage(file);
                }}
              />
            </label>
          )}
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleHeading({ level: 2 }).run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              H2
            </span>
            <span>{t("writing.slashHeading")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleBulletList().run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              ☷
            </span>
            <span>{t("writing.slashList")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleTaskList().run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              ☐
            </span>
            <span>{t("writing.slashTask")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wr-slash-item"
            onClick={() => runSlashCommand(() => editor.chain().focus().toggleBlockquote().run())}
          >
            <span className="wr-slash-icon" aria-hidden>
              ❝
            </span>
            <span>{t("writing.slashQuote")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/* Glifos da bolha — um traço, currentColor, mesma família do resto do app (SourceIcon/PageGlyph). */
const svg = {
  width: 15,
  height: 15,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

function IconList() {
  return (
    <svg {...svg}>
      <path d="M6 4h7M6 8h7M6 12h7" />
      <circle cx="3" cy="4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3" cy="12" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

function IconTask() {
  return (
    <svg {...svg}>
      <rect x="2" y="3" width="10" height="10" rx="2.5" />
      <path d="m4.6 8 2 2 4-4.4" />
    </svg>
  );
}

function IconQuote() {
  return (
    <svg {...svg}>
      <path d="M3.5 3v10" strokeWidth={2} />
      <path d="M7 5h6M7 8.5h6M7 12h3.5" />
    </svg>
  );
}

/** Ctrl/Cmd+Shift+V: texto colado vira nós literais, sem passar por `mdToBlocks` — "**"/"#"/"-"
 *  ficam sinais de pontuação, não marcação. Linha em branco separa parágrafo; quebra simples
 *  dentro de um vira hardBreak — mesma convenção do `plainTextFrag` que existia do lado DOM. */
function plainTextTiptapDoc(text: string): JSONContent {
  const paras = text.split(/\n{2,}/);
  const content: JSONContent[] = paras.map((para) => {
    const inline: JSONContent[] = [];
    para.split("\n").forEach((line, i) => {
      if (i > 0) inline.push({ type: "hardBreak" });
      if (line) inline.push({ type: "text", text: line });
    });
    return inline.length ? { type: "paragraph", content: inline } : { type: "paragraph" };
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}
