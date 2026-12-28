// src/features/writing/tiptapSchema.ts — o schema do Caderno. Único lugar do app que monta a
// lista de extensões do Tiptap, pra `tiptapBridge.ts` (puro) e o `Editor` usarem exatamente o
// MESMO schema — divergir os dois reintroduziria o problema que a troca de motor existe pra
// matar: estrutura que passa num lado e quebra no outro.
//
// Cada node/mark aqui tem correspondência 1:1 com um `kind`/campo de `richtext.ts` (Block/Inline).
// Nada a mais: Underline, por exemplo, o StarterKit liga por padrão e nosso modelo não tem —
// desligado de propósito, senão o schema aceitaria uma marca que a ponte não sabe salvar.

import { getSchema, mergeAttributes, Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { PAGE_GLYPH_PATHS } from "./PageGlyph";

/** Um atalho para outra página do próprio Caderno. O conteúdo salvo guarda só o ID: o rótulo é
 * resolvido pela tela que abriu o Caderno, portanto renomear a filha não exige regravar cada mãe. */
export const PageReference = Node.create({
  name: "pageReference",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      pageId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-page-ref") ?? "",
        renderHTML: (attributes) => ({ "data-page-ref": attributes.pageId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-page-ref]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        class: "wr-page-ref",
        "data-page-ref-block": "true",
        contenteditable: "false",
        role: "button",
        tabindex: "0",
      }),
      [
        "span",
        { class: "wr-page-ref-icon", "aria-hidden": "true" },
        [
          "http://www.w3.org/2000/svg svg",
          {
            width: "14",
            height: "14",
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          ...PAGE_GLYPH_PATHS.map((d) => ["path", { d }]),
        ],
      ],
      ["span", { class: "wr-page-ref-label" }, "Página"],
    ];
  },
});

/** Imagem privada do Caderno (CONTRACTS §20): o documento guarda só o id; a imagem vem do Worker,
 *  com o acesso da página. Sem `src` arbitrário: colar uma imagem externa não cria este nó. */
export const NoteImage = Node.create({
  name: "noteImage",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      imageId: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-image-ref") ?? "",
        renderHTML: (attributes) => ({ "data-image-ref": attributes.imageId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "img[data-image-ref]" }];
  },
  renderHTML({ HTMLAttributes, node }) {
    const id = String(node.attrs.imageId ?? "");
    return [
      "img",
      mergeAttributes(HTMLAttributes, {
        class: "wr-image",
        src: `/api/writing/images/${encodeURIComponent(id)}`,
        alt: "",
        loading: "lazy",
      }),
    ];
  },
});

export const TIPTAP_EXTENSIONS = [
  StarterKit.configure({
    underline: false, // sem par no Inline (bold/em/strike/code/href) — não inventar capacidade
    heading: { levels: [1, 2, 3] }, // mdToBlocks só entende #/##/### (CONTRACTS: 3 níveis)
    link: {
      openOnClick: false, // navegação é decisão da UI, não do schema
      autolink: false, // autolink duplicaria a regra de URL solta que já mora em richtext.ts
      defaultProtocol: "https",
    },
    // O StarterKit v3 liga isto por padrão: se o documento termina em título, lista, citação ou
    // bloco de código, ele GRAVA um parágrafo vazio no fim assim que a superfície recebe o foco.
    // A intenção é boa (um lugar pra clicar e continuar escrevendo), mas o efeito medido é ruim:
    // (1) é uma mudança de comportamento que ninguém pediu — hoje, em produção, abrir uma página
    // e clicar nela não muda uma vírgula do texto; (2) o parágrafo é uma EDIÇÃO de verdade, então
    // o autosave grava e o `updated_at` sobe: a página passa a aparecer no topo de "as mexidas por
    // último" (o buscador do Caderno e a Prateleira de Áreas) por ter sido apenas LIDA. O app
    // mentindo sobre o que a pessoa fez é pior do que a falta do atalho. Se o "clicar embaixo pra
    // continuar" for desejado, é decisão de UI — entra pela porta da Fase 2, julgada em tela.
    trailingNode: false,
  }),
  TaskList,
  TaskItem.configure({ nested: false }), // nosso Block "li" não tem nível — ver tiptapBridge.ts
  PageReference,
  NoteImage,
];

/** Schema puro (prosemirror-model), sem EditorView e sem DOM — o que permite validar estrutura em
 *  teste Node comum, sem happy-dom. */
export const tiptapSchema = getSchema(TIPTAP_EXTENSIONS);

/** A validação de verdade. ARMADILHA MEDIDA: `schema.nodeFromJSON(json)` sozinho NÃO valida a
 *  expressão de conteúdo do node — ele só reconstrói a árvore a partir do JSON, aceitando
 *  quietamente um `<blockquote>` com TEXTO solto dentro (sem `<paragraph>`), que o schema declara
 *  como `block+`. Quem valida é `.check()`, chamado à parte. Sem este helper, escrever
 *  `nodeFromJSON(doc)` num `try/catch` "prova" que o schema aceitou uma estrutura que ele na
 *  verdade nunca examinou — foi o que aconteceu na primeira versão do teste desta ponte: 57 casos
 *  verdes que não provavam nada sobre estrutura, só sobre parsing de JSON. */
export function parseAndValidate(doc: unknown) {
  const node = tiptapSchema.nodeFromJSON(doc);
  node.check(); // lança Error se algum node não bater com o content-expression do schema
  return node;
}
