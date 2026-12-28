// src/features/writing/tiptapBridge.ts — a ponte Fase 1: Block[] ↔ documento do Tiptap.
//
// POR QUE ISTO EXISTE: o Caderno guarda markdown (cifra, compartilhamento e busca esperam
// string), mas a Fase 0 mostrou o preço de editar markdown com `execCommand`/contentEditable —
// quatro classes de bug (título que não formatava, citação que só adicionava, Ctrl+Z errado,
// texto colado grudando) vinham do MESMO lugar: o navegador decide a estrutura, e a gente corre
// atrás corrigindo caso a caso. O Tiptap resolve isso invertendo quem manda — o SCHEMA decide o
// que é estrutura válida, e o que não é simplesmente não entra.
//
// Este módulo é a fronteira PURA (sem DOM, sem React, sem EditorView) entre o `Block[]` que
// `richtext.ts` já sabe ler/escrever de markdown e o JSON que o Tiptap edita. O caminho completo
// de salvar vira: markdown → Block[] (mdToBlocks, já existe) → doc Tiptap (aqui) … edição … doc
// Tiptap → Block[] (aqui) → markdown (blocksToMd, já existe). NENHUM dialeto novo de markdown —
// blocksToMd continua sendo a única verdade de como o body é serializado.
//
// A diferença que importa: `domToBlocks` (Fase 0) precisou de uma função `walk` recursiva pra
// não confundir bloco aninhado com texto solto, porque contentEditable deixa QUALQUER estrutura
// acontecer. Aqui, ler `doc.content` é só percorrer — o schema (tiptapSchema.ts) já garantiu, na
// hora de montar o documento, que blockquote só tem parágrafo dentro, que taskItem tem `checked`
// como boolean, etc. "Estrutura inválida impossível" não é slogan: é o `nodeFromJSON` do
// prosemirror-model lançando antes mesmo de chegar aqui.

import type { JSONContent } from "@tiptap/core";
import { domToBlocks, type Block, type Inline } from "./richtext";

// ---------------------------------------------------------------- Block[] → doc do Tiptap

function inlineToJSONs(n: Inline): JSONContent[] {
  if (!n.text) return [];
  const marks: { type: string; attrs?: Record<string, unknown> }[] = [];
  if (n.bold) marks.push({ type: "bold" });
  if (n.em) marks.push({ type: "italic" });
  if (n.strike) marks.push({ type: "strike" });
  if (n.code) marks.push({ type: "code" });
  if (n.href) marks.push({ type: "link", attrs: { href: n.href } });

  // `\n` dentro de um Inline (o round-trip de <br> no lado DOM) vira hardBreak — texto puro com
  // \n não é como o Tiptap representa quebra de linha, e um round-trip perderia a quebra.
  const partes = n.text.split("\n");
  const out: JSONContent[] = [];
  partes.forEach((parte, i) => {
    if (i > 0) out.push({ type: "hardBreak" });
    if (parte) out.push(marks.length ? { type: "text", text: parte, marks } : { type: "text", text: parte });
  });
  return out;
}

const inlinesToJSON = (inlines: Inline[]): JSONContent[] => inlines.flatMap(inlineToJSONs);

function paragraphJSON(inlines: Inline[]): JSONContent {
  const content = inlinesToJSON(inlines);
  return content.length ? { type: "paragraph", content } : { type: "paragraph" };
}

const HEADING_LEVEL: Record<"h1" | "h2" | "h3", 1 | 2 | 3> = { h1: 1, h2: 2, h3: 3 };

/** Constrói o documento do Tiptap a partir dos blocos FLAT que `mdToBlocks` produz. Blocos do
 *  mesmo grupo (citação seguida de citação, item de lista seguido do mesmo tipo de item — o
 *  mesmo critério que `glued()` usa em `blocksToMd` pra decidir o espaçamento) viram UM node
 *  aninhado: é o inverso exato do que `tiptapDocToBlocks` faz na volta. */
export function blocksToTiptapDoc(blocks: Block[]): JSONContent {
  const content: JSONContent[] = [];
  let i = 0;

  while (i < blocks.length) {
    const b = blocks[i]!;

    if (b.kind === "quote") {
      // "quote" NÃO é um membro discriminado próprio de `Block` — divide o mesmo formato de
      // {kind: "p"|"h1"|"h2"|"h3"|"quote"; inlines} que p/h1/h2/h3, então `Extract` não isola só
      // ele (dá `never`). Só `inlines` importa aqui.
      const grupo: { inlines: Inline[] }[] = [];
      while (i < blocks.length && blocks[i]!.kind === "quote") {
        grupo.push(blocks[i] as { inlines: Inline[] });
        i++;
      }
      content.push({ type: "blockquote", content: grupo.map((g) => paragraphJSON(g.inlines)) });
      continue;
    }

    if (b.kind === "li") {
      const chave = `${b.ordered}:${b.task}`;
      const grupo: Extract<Block, { kind: "li" }>[] = [];
      while (i < blocks.length) {
        const cur = blocks[i]!;
        if (cur.kind !== "li" || `${cur.ordered}:${cur.task}` !== chave) break;
        grupo.push(cur);
        i++;
      }
      if (b.task) {
        content.push({
          type: "taskList",
          content: grupo.map((g) => ({
            type: "taskItem",
            attrs: { checked: g.checked },
            content: [paragraphJSON(g.inlines)],
          })),
        });
      } else {
        content.push({
          type: b.ordered ? "orderedList" : "bulletList",
          content: grupo.map((g) => ({ type: "listItem", content: [paragraphJSON(g.inlines)] })),
        });
      }
      continue;
    }

    if (b.kind === "code") {
      content.push(b.text ? { type: "codeBlock", content: [{ type: "text", text: b.text }] } : { type: "codeBlock" });
      i++;
      continue;
    }
    if (b.kind === "hr") {
      content.push({ type: "horizontalRule" });
      i++;
      continue;
    }
    if (b.kind === "page") {
      content.push({ type: "pageReference", attrs: { pageId: b.pageId } });
      i++;
      continue;
    }
    if (b.kind === "image") {
      content.push({ type: "noteImage", attrs: { imageId: b.imageId } });
      i++;
      continue;
    }
    if (b.kind === "h1" || b.kind === "h2" || b.kind === "h3") {
      const inlineContent = inlinesToJSON(b.inlines);
      content.push({
        type: "heading",
        attrs: { level: HEADING_LEVEL[b.kind] },
        ...(inlineContent.length ? { content: inlineContent } : {}),
      });
      i++;
      continue;
    }
    // "p"
    content.push(paragraphJSON(b.inlines));
    i++;
  }

  // documento sem bloco nenhum não é válido pro schema (doc: "block+") — mesma regra que
  // `blocksToDom` já segue do lado DOM pra página em branco.
  if (!content.length) content.push({ type: "paragraph" });
  return { type: "doc", content };
}

/** Converte a fatia HTML do clipboard em nós do nosso schema. O documento auxiliar nunca é
 * anexado à página: estilos, scripts e atributos do aplicativo de origem ficam para trás;
 * `domToBlocks` preserva somente títulos, listas, citações e marcas aceitas pelo Caderno. */
export function clipboardHtmlToTiptapDoc(html: string, ownerDocument: Document): JSONContent {
  const Parser = ownerDocument.defaultView?.DOMParser;
  if (!Parser) return blocksToTiptapDoc([]);
  const parsed = new Parser().parseFromString(html, "text/html");
  return blocksToTiptapDoc(domToBlocks(parsed.body));
}

// ---------------------------------------------------------------- doc do Tiptap → Block[]

function jsonInlinesRaw(nodes: JSONContent[] | undefined): Inline[] {
  const out: Inline[] = [];
  (nodes ?? []).forEach((n) => {
    if (n.type === "hardBreak") {
      out.push({ text: "\n" });
      return;
    }
    if (n.type !== "text") return; // nó de bloco dentro de conteúdo inline não deveria existir — schema barra
    const marks = n.marks ?? [];
    const tem = (t: string) => marks.some((m) => m.type === t);
    const link = marks.find((m) => m.type === "link");
    const inline: Inline = { text: n.text ?? "" };
    if (tem("bold")) inline.bold = true;
    if (tem("italic")) inline.em = true;
    if (tem("strike")) inline.strike = true;
    if (tem("code")) inline.code = true;
    if (link?.attrs?.href) inline.href = String(link.attrs.href);
    out.push(inline);
  });
  return out;
}

/** Junta pedaços vizinhos com a MESMA formatação — o mesmo problema que `domToBlocks` resolve:
 *  editar no meio de um trecho pode fatiar um texto em vários nós, e sem isto o markdown sairia
 *  `**a****b**`. Aqui importa menos (o Tiptap tende a manter os nós já mesclados), mas um doc que
 *  chegou de fora (colar, versão antiga) pode não vir assim. */
function mergeInlines(list: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of list) {
    const p = out[out.length - 1];
    if (
      p &&
      !!p.bold === !!n.bold &&
      !!p.em === !!n.em &&
      !!p.strike === !!n.strike &&
      !!p.code === !!n.code &&
      p.href === n.href
    ) {
      p.text += n.text;
    } else out.push({ ...n });
  }
  return out.filter((n) => n.text !== "");
}

function readLeafInlines(node: JSONContent): Inline[] {
  const merged = mergeInlines(jsonInlinesRaw(node.content));
  return merged.length ? merged : [{ text: "" }]; // bloco vazio É informação (o respiro que a pessoa deixou)
}

interface ListBase {
  ordered: boolean;
  task: boolean;
}

/** Lê o documento do Tiptap de volta pra `Block[]` — o formato que `blocksToMd` já sabe
 *  serializar pra markdown sem mudar uma linha. */
export function tiptapDocToBlocks(doc: JSONContent): Block[] {
  const out: Block[] = [];

  /** Lê um `listItem`/`taskItem`.
   *
   *  O schema permite MAIS COISA dentro de um item do que o `Block` flat sabe descrever:
   *  `listItem` é `"paragraph block*"` e `taskItem` é `"paragraph+"`. Ou seja, um item pode ter um
   *  segundo parágrafo, uma citação, um bloco de código — e tem, de verdade: colar várias linhas
   *  com o cursor dentro de um item produz exatamente isso.
   *
   *  ISTO JÁ FOI PERDA DE TEXTO (achado no QA de 2026-08-18, antes do merge): a versão anterior
   *  lia só o PRIMEIRO parágrafo e as sublistas, e descartava o resto em silêncio. Na tela os três
   *  parágrafos colados apareciam; o autosave gravava `- item` e mais nada, e ao reabrir tinham
   *  sumido. É o mesmo defeito que a Fase 0 existiu pra matar (tela e dado divergindo), agora
   *  vindo do lado novo.
   *
   *  Regra: NADA é descartado. Parágrafo extra continua na lista, como item irmão — que é o que
   *  o Notion faz ao colar várias linhas num item, e o que preserva a leitura. Qualquer outro
   *  bloco (sublista, citação, código) passa pelo MESMO despacho do topo. Perde-se o degrau de
   *  indentação (o `Block` flat não tem nível, mesma decisão da Fase 0 em `domToBlocks`) —
   *  nunca o texto. */
  const readListItem = (li: JSONContent, base: ListBase, checked: boolean) => {
    const filhos = li.content ?? [];
    const primeiro = filhos[0];
    const inlines = primeiro && primeiro.type === "paragraph" ? readLeafInlines(primeiro) : [{ text: "" }];
    out.push({ kind: "li", ordered: base.ordered, task: base.task, checked, inlines });

    filhos.slice(1).forEach((filho) => {
      if (filho.type === "paragraph") {
        // continua NA lista (item irmão): vira `- texto`, não um parágrafo solto que quebraria
        // a lista em duas. Item de tarefa extra nasce aberto — "feito" é do item original.
        out.push({
          kind: "li",
          ordered: base.ordered,
          task: base.task,
          checked: false,
          inlines: readLeafInlines(filho),
        });
        return;
      }
      emitBlock(filho);
    });
  };

  const emitBlock = (node: JSONContent) => {
    switch (node.type) {
      case "paragraph":
        out.push({ kind: "p", inlines: readLeafInlines(node) });
        return;
      case "heading": {
        const nivel = Number(node.attrs?.level ?? 1);
        const kind = nivel === 1 ? "h1" : nivel === 2 ? "h2" : "h3";
        out.push({ kind, inlines: readLeafInlines(node) });
        return;
      }
      case "blockquote":
        (node.content ?? []).forEach((filho) => {
          if (filho.type === "paragraph") {
            out.push({ kind: "quote", inlines: readLeafInlines(filho) });
            return;
          }
          emitBlock(filho); // bloco não-parágrafo dentro da citação: sai da citação, mas SAI (não some)
        });
        return;
      case "bulletList":
        (node.content ?? []).forEach((li) => readListItem(li, { ordered: false, task: false }, false));
        return;
      case "orderedList":
        (node.content ?? []).forEach((li) => readListItem(li, { ordered: true, task: false }, false));
        return;
      case "taskList":
        (node.content ?? []).forEach((li) => readListItem(li, { ordered: false, task: true }, !!li.attrs?.checked));
        return;
      case "codeBlock":
        out.push({ kind: "code", text: (node.content ?? []).map((t) => t.text ?? "").join("") });
        return;
      case "horizontalRule":
        out.push({ kind: "hr" });
        return;
      case "noteImage": {
        const imageId = String(node.attrs?.imageId ?? "");
        if (imageId) out.push({ kind: "image", imageId });
        return;
      }
      case "pageReference": {
        const pageId = String(node.attrs?.pageId ?? "");
        // Documento antigo ou colagem externa não pode fabricar uma referência sem destino.
        // Ignorar o nó inválido conserva todos os blocos conhecidos ao redor.
        if (pageId) out.push({ kind: "page", pageId });
        return;
      }
      default:
        // Tipo que o schema não conhece não chega aqui. Mas se um dia chegar (extensão nova,
        // documento de outra versão), o texto de dentro NÃO se perde: vira parágrafo.
        if (node.content?.length) out.push({ kind: "p", inlines: readLeafInlines(node) });
        return;
    }
  };

  (doc.content ?? []).forEach(emitBlock);
  return out;
}
