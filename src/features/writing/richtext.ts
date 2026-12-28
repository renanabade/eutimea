// src/features/writing/richtext.ts — a ponte entre o markdown guardado e o documento EDITÁVEL.
//
// Por que existe: escrever não pode ter "modo edição" com asterisco na tela. A superfície é
// contentEditable, onde o navegador já faz negrito/itálico ao vivo (execCommand) como no Word —
// seleciona e formata, ou liga o negrito e sai digitando formatado. Mas o `body` continua sendo
// markdown puro, porque é o que a cifra em repouso, o compartilhamento e o parser de leitura
// esperam. Este módulo faz as duas traduções.
//
// O miolo é PURO e testável (markdown ↔ blocos). Só as duas pontas finas encostam no DOM, e elas
// constroem com createElement/textContent — nunca innerHTML — pra `<script>` digitado pela pessoa
// continuar virando TEXTO (CONTRACTS §8).

export interface Inline {
  text: string;
  bold?: boolean;
  em?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
}

export type Block =
  | { kind: "p" | "h1" | "h2" | "h3" | "quote"; inlines: Inline[] }
  | { kind: "li"; inlines: Inline[]; ordered: boolean; task: boolean; checked: boolean }
  | { kind: "code"; text: string }
  | { kind: "hr" }
  /** Link interno compacto. O título não entra no corpo: o id é estável quando a página muda de nome. */
  | { kind: "page"; pageId: string }
  /** Imagem privada do Caderno: o corpo guarda só o id (CONTRACTS §20), nunca a imagem. */
  | { kind: "image"; imageId: string };

const PAGE_REFERENCE = /^\s*\[\[page:([a-zA-Z0-9_-]{1,160})\]\]\s*$/;
const IMAGE_REFERENCE = /^\s*\[\[image:([a-zA-Z0-9_-]{1,160})\]\]\s*$/;

export function imageReferenceFromMarkdown(line: string): string | null {
  return IMAGE_REFERENCE.exec(line)?.[1] ?? null;
}

export function imageReferenceMarkdown(imageId: string): string {
  return `[[image:${imageId}]]`;
}

export function pageReferenceFromMarkdown(line: string): string | null {
  return PAGE_REFERENCE.exec(line)?.[1] ?? null;
}

export function pageReferenceMarkdown(pageId: string): string {
  return `[[page:${pageId}]]`;
}

// ---------------------------------------------------------------- markdown → blocos (PURO)

/** Mesma lista branca do parser de leitura: tira o que não pode compor um esquema antes de
 *  decidir, porque o navegador ignora invisível DENTRO do esquema ("java\tscript:" executa). */
export function safeHref(raw: string): string | null {
  const s = raw.trim();
  const probe = s.replace(/[^a-zA-Z0-9+\-.:/@]/g, "").toLowerCase();
  return /^(https?:\/\/|mailto:)/.test(probe) ? s : null;
}

const INLINE_RULES: { re: RegExp; make: (m: RegExpExecArray) => Inline | null }[] = [
  { re: /^`([^`]+)`/, make: (m) => ({ text: m[1]!, code: true }) },
  {
    re: /^\[([^\]\n]*)\]\(([^)\s]+)\)/,
    make: (m) => {
      const href = safeHref(m[2]!);
      return href ? { text: m[1] || m[2]!, href } : null; // sem esquema válido: cai pra texto cru
    },
  },
  { re: /^\*\*\*([^*\n]+)\*\*\*/, make: (m) => ({ text: m[1]!, bold: true, em: true }) },
  { re: /^\*\*([^*\n]+)\*\*/, make: (m) => ({ text: m[1]!, bold: true }) },
  { re: /^\*([^*\n]+)\*/, make: (m) => ({ text: m[1]!, em: true }) },
  { re: /^~~([^~\n]+)~~/, make: (m) => ({ text: m[1]!, strike: true }) },
  { re: /^(https?:\/\/[^\s<>()[\]]+)/, make: (m) => ({ text: m[1]!, href: m[1]! }) },
];

function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  let i = 0;
  const flush = () => {
    if (buf) {
      out.push({ text: buf });
      buf = "";
    }
  };
  while (i < text.length) {
    const rest = text.slice(i);
    let hit = false;
    for (const rule of INLINE_RULES) {
      const m = rule.re.exec(rest);
      if (!m) continue;
      const node = rule.make(m);
      if (node) {
        flush();
        out.push(node);
      } else {
        buf += m[0];
      }
      i += m[0].length;
      hit = true;
      break;
    }
    if (!hit) {
      buf += text[i];
      i += 1;
    }
  }
  flush();
  return out.length ? out : [{ text: "" }];
}

export function mdToBlocks(md: string): Block[] {
  const out: Block[] = [];
  const lines = md.split("\n");
  let code: string[] | null = null;

  for (const line of lines) {
    if (/^```/.test(line)) {
      if (code === null) code = [];
      else {
        out.push({ kind: "code", text: code.join("\n") });
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }

    const pageId = pageReferenceFromMarkdown(line);
    if (pageId) {
      out.push({ kind: "page", pageId });
      continue;
    }
    const imageId = imageReferenceFromMarkdown(line);
    if (imageId) {
      out.push({ kind: "image", imageId });
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push({ kind: "hr" });
      continue;
    }

    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      out.push({ kind: (["h1", "h2", "h3"] as const)[h[1]!.length - 1]!, inlines: parseInline(h[2]!) });
      continue;
    }
    const task = /^\s*[-*+]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    if (task) {
      out.push({ kind: "li", ordered: false, task: true, checked: task[1] !== " ", inlines: parseInline(task[2]!) });
      continue;
    }
    const num = /^\s*(\d+)\.\s+(.*)$/.exec(line);
    if (num) {
      out.push({ kind: "li", ordered: true, task: false, checked: false, inlines: parseInline(num[2]!) });
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      out.push({ kind: "li", ordered: false, task: false, checked: false, inlines: parseInline(bullet[1]!) });
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      out.push({ kind: "quote", inlines: parseInline(q[1]!) });
      continue;
    }

    // linha vazia entre parágrafos não vira bloco: o documento editável já separa por <p>
    if (line.trim() === "") continue;
    out.push({ kind: "p", inlines: parseInline(line) });
  }
  if (code !== null) out.push({ kind: "code", text: code.join("\n") });
  return out;
}

// ---------------------------------------------------------------- blocos → markdown (PURO)

function inlineToMd(n: Inline): string {
  let t = n.text;
  if (!t) return "";
  if (n.code) return "`" + t + "`";
  if (n.bold && n.em) t = `***${t}***`;
  else if (n.bold) t = `**${t}**`;
  else if (n.em) t = `*${t}*`;
  if (n.strike) t = `~~${t}~~`;
  // link cujo rótulo É a própria URL sai solto: escrever [x](x) é ruído no arquivo
  if (n.href) t = n.href === n.text ? n.href : `[${t}](${n.href})`;
  return t;
}

/** Blocos que se encostam sem linha em branco: itens seguidos da MESMA lista, e linhas seguidas
 *  da mesma citação. Todo o resto ganha respiro, que é o markdown canônico — e é o que faz o
 *  arquivo continuar legível fora do app. */
function glued(prev: Block, b: Block): boolean {
  if (prev.kind === "li" && b.kind === "li") return prev.ordered === b.ordered && prev.task === b.task;
  return prev.kind === "quote" && b.kind === "quote";
}

export function blocksToMd(blocks: Block[]): string {
  const lines: string[] = [];
  let ord = 0;
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    if (!(b.kind === "li" && b.ordered)) ord = 0;
    if (prev && !glued(prev, b)) lines.push("");

    if (b.kind === "hr") {
      lines.push("---");
      return;
    }
    if (b.kind === "page") {
      lines.push(pageReferenceMarkdown(b.pageId));
      return;
    }
    if (b.kind === "image") {
      lines.push(imageReferenceMarkdown(b.imageId));
      return;
    }
    if (b.kind === "code") {
      lines.push("```", b.text, "```");
      return;
    }

    const text = b.inlines.map(inlineToMd).join("");
    if (b.kind === "li") {
      if (b.task) lines.push(`- [${b.checked ? "x" : " "}] ${text}`);
      else if (b.ordered) {
        ord += 1;
        lines.push(`${ord}. ${text}`);
      } else lines.push(`- ${text}`);
      return;
    }
    if (b.kind === "quote") {
      lines.push(`> ${text}`);
      return;
    }
    if (b.kind === "h1") {
      lines.push(`# ${text}`);
      return;
    }
    if (b.kind === "h2") {
      lines.push(`## ${text}`);
      return;
    }
    if (b.kind === "h3") {
      lines.push(`### ${text}`);
      return;
    }
    lines.push(text);
  });
  return lines.join("\n");
}

/** Atalho: markdown → markdown normalizado. Serve pra provar, no teste, que a ida-e-volta não
 *  perde nem inventa marcação. */
export const roundTrip = (md: string): string => blocksToMd(mdToBlocks(md));

// ------------------------------------------------------- pontas de DOM (finas, sem innerHTML)

/** Constrói o documento editável. Usa createElement/textContent SEMPRE — nunca innerHTML — pra
 *  `<script>` escrito pela pessoa continuar sendo texto (§8). É o inverso de `domToMd`. */
export function blocksToDom(blocks: Block[], doc: Document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  let list: HTMLElement | null = null;
  let listKey = "";

  const inlineNodes = (inlines: Inline[], into: HTMLElement) => {
    for (const n of inlines) {
      if (!n.text) continue;
      let node: HTMLElement | Text = doc.createTextNode(n.text);
      if (n.code) {
        const e = doc.createElement("code");
        e.appendChild(node);
        node = e;
      }
      if (n.em) {
        const e = doc.createElement("em");
        e.appendChild(node);
        node = e;
      }
      if (n.bold) {
        const e = doc.createElement("strong");
        e.appendChild(node);
        node = e;
      }
      if (n.strike) {
        const e = doc.createElement("s");
        e.appendChild(node);
        node = e;
      }
      if (n.href) {
        const a = doc.createElement("a");
        a.href = n.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer nofollow";
        a.appendChild(node);
        node = a;
      }
      into.appendChild(node);
    }
    // bloco vazio precisa de <br> pro cursor ter onde pousar (senão o contentEditable o colapsa)
    if (!into.childNodes.length) into.appendChild(doc.createElement("br"));
  };

  for (const b of blocks) {
    if (b.kind === "li") {
      const key = `${b.ordered ? "ol" : "ul"}:${b.task}`;
      if (!list || listKey !== key) {
        list = doc.createElement(b.ordered ? "ol" : "ul");
        if (b.task) list.dataset.task = "1";
        listKey = key;
        frag.appendChild(list);
      }
      const li = doc.createElement("li");
      if (b.task) {
        li.dataset.task = b.checked ? "x" : " ";
        // o quadradinho é decoração do CSS (::before): manter fora do fluxo de texto evita que
        // o contentEditable deixe a pessoa apagar/editar o marcador por acidente
      }
      inlineNodes(b.inlines, li);
      list.appendChild(li);
      continue;
    }
    list = null;
    listKey = "";
    if (b.kind === "hr") {
      frag.appendChild(doc.createElement("hr"));
      continue;
    }
    if (b.kind === "image") {
      const img = doc.createElement("img");
      img.dataset.imageRef = b.imageId;
      img.src = `/api/writing/images/${encodeURIComponent(b.imageId)}`;
      img.alt = "";
      img.loading = "lazy";
      frag.appendChild(img);
      continue;
    }
    if (b.kind === "page") {
      const ref = doc.createElement("div");
      ref.dataset.pageRef = b.pageId;
      ref.textContent = "Página";
      frag.appendChild(ref);
      continue;
    }
    if (b.kind === "code") {
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      code.textContent = b.text;
      pre.appendChild(code);
      frag.appendChild(pre);
      continue;
    }
    const tag = b.kind === "quote" ? "blockquote" : b.kind;
    const el = doc.createElement(tag);
    inlineNodes(b.inlines, el);
    frag.appendChild(el);
  }
  if (!frag.childNodes.length) {
    // O <br> aqui é pela MESMA razão do bloco vazio acima, e faltava só neste caminho — o da
    // PÁGINA EM BRANCO, que é justamente por onde todo mundo começa. Um <p></p> sem nada dentro
    // tem altura ZERO: clicar pra escrever não achava bloco nenhum, o cursor pousava na raiz do
    // editável, e ali `formatBlock` não tem o que formatar. Era a causa de "escrevo # e dou
    // espaço, o # some e não vira título" numa página recém-criada.
    const p = doc.createElement("p");
    p.appendChild(doc.createElement("br"));
    frag.appendChild(p);
  }
  return frag;
}

/** Tags que ocupam uma LINHA própria no documento. Existem pra responder UMA pergunta: este
 *  elemento tem bloco dentro dele? Se tem, ele não é uma folha de texto, e descer nele é
 *  obrigatório — ver o `default` do `walk`. */
const BLOCO_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "hr",
  "ul",
  "ol",
  "li",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "figure",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
]);

const LISTA_TAGS = new Set(["ul", "ol"]);

function temBlocoDentro(el: HTMLElement): boolean {
  for (const filho of Array.from(el.children)) {
    if (BLOCO_TAGS.has(filho.tagName.toLowerCase())) return true;
  }
  return false;
}

/** Lê o documento editável de volta pra blocos. Tolerante de propósito: o contentEditable e o
 *  "colar de fora" produzem markup que nós nunca geramos (div, span, b, i, font…), e perder o
 *  texto de alguém por causa de uma tag inesperada seria imperdoável. Tag desconhecida vira
 *  parágrafo; formatação desconhecida vira texto puro.
 *
 *  ANINHAMENTO (corrigido 2026-08-18). Esta função lia bloco SÓ no primeiro nível: qualquer bloco
 *  dentro de outro caía no `readInlines`, que junta nó de texto atrás de nó de texto SEM
 *  SEPARADOR. Duas linhas viravam uma: `<div><p>a</p><p>b</p></div>` salvava `ab`. E aninhamento
 *  não é hipótese — `range.insertNode()` com o cursor dentro de um parágrafo enfia `<h1>`, `<ul>`
 *  e `<p>` DENTRO dele, que é o que acontece ao colar várias linhas de uma vez. O texto aparecia
 *  certo na tela e o autosave já gravava a versão grudada; ao reabrir, tinha virado um parágrafo
 *  corrido. Num app cujo contrato é nunca perder texto, era o pior defeito da tela. */
export function domToBlocks(root: HTMLElement): Block[] {
  const out: Block[] = [];

  const readInlines = (node: Node, ctx: Inline = { text: "" }, pular?: Set<string>): Inline[] => {
    const acc: Inline[] = [];
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        const text = child.textContent ?? "";
        if (text) acc.push({ ...ctx, text });
        return;
      }
      if (child.nodeType !== 1) return;
      const el = child as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (pular?.has(tag)) return; // quem lê o <li> pula a sublista: ela é bloco, não texto do item
      if (tag === "br") {
        acc.push({ ...ctx, text: "\n" });
        return;
      }
      const next: Inline = { ...ctx };
      if (tag === "strong" || tag === "b") next.bold = true;
      if (tag === "em" || tag === "i") next.em = true;
      if (tag === "s" || tag === "del" || tag === "strike") next.strike = true;
      if (tag === "code") next.code = true;
      if (tag === "a") {
        const href = safeHref(el.getAttribute("href") ?? "");
        if (href) next.href = href;
      }
      acc.push(...readInlines(el, next, pular));
    });
    return acc;
  };

  /** Junta pedaços vizinhos com a MESMA formatação: o contentEditable adora fatiar um texto em
   *  vários nós ao editar no meio, e sem isto o markdown sairia `**a****b**`. */
  const merge = (list: Inline[]): Inline[] => {
    const m: Inline[] = [];
    for (const n of list) {
      const p = m[m.length - 1];
      if (
        p &&
        !!p.bold === !!n.bold &&
        !!p.em === !!n.em &&
        !!p.strike === !!n.strike &&
        !!p.code === !!n.code &&
        p.href === n.href
      ) {
        p.text += n.text;
      } else m.push({ ...n });
    }
    return m.filter((n) => n.text !== "");
  };

  const pushLeaf = (el: HTMLElement, kind: "p" | "h1" | "h2" | "h3" | "quote", pular?: Set<string>) => {
    const inlines = merge(readInlines(el, { text: "" }, pular));
    // linha visualmente vazia continua sendo um parágrafo: é o respiro que a pessoa digitou
    out.push({ kind, inlines: inlines.length ? inlines : [{ text: "" }] });
  };

  /** Uma lista e as sublistas dentro dela. O modelo de blocos não tem NÍVEL, então uma sublista
   *  vira itens próprios: perde-se o degrau, nunca o texto. Ler o <li> pulando as sublistas é o
   *  que impede o texto delas de grudar no fim do item pai. */
  const pushList = (lista: HTMLElement, ordered: boolean) => {
    lista.querySelectorAll(":scope > li").forEach((node) => {
      const li = node as HTMLElement;
      const mark = li.dataset.task;
      out.push({
        kind: "li",
        ordered,
        task: mark !== undefined,
        checked: mark === "x",
        inlines: merge(readInlines(li, { text: "" }, LISTA_TAGS)),
      });
      li.querySelectorAll(":scope > ul, :scope > ol").forEach((sub) => {
        const subEl = sub as HTMLElement;
        pushList(subEl, subEl.tagName.toLowerCase() === "ol");
      });
    });
  };

  const walk = (parent: Node) => {
    parent.childNodes.forEach((node) => {
      if (node.nodeType === 3) {
        const text = node.textContent ?? "";
        if (text.trim()) out.push({ kind: "p", inlines: [{ text }] });
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as HTMLElement;
      if (el.dataset.pageRef) {
        out.push({ kind: "page", pageId: el.dataset.pageRef });
        return;
      }
      if (el.dataset.imageRef) {
        out.push({ kind: "image", imageId: el.dataset.imageRef });
        return;
      }
      switch (el.tagName.toLowerCase()) {
        case "h1":
          pushLeaf(el, "h1");
          break;
        case "h2":
          pushLeaf(el, "h2");
          break;
        case "h3":
          pushLeaf(el, "h3");
          break;
        case "blockquote": {
          // `formatBlock("blockquote")` produz <blockquote><p>a</p><p>b</p></blockquote>: sem
          // descer aqui, "a" e "b" saíam grudados numa linha só.
          if (!temBlocoDentro(el)) {
            pushLeaf(el, "quote");
            break;
          }
          el.childNodes.forEach((f) => {
            if (f.nodeType === 3) {
              const txt = f.textContent ?? "";
              if (txt.trim()) out.push({ kind: "quote", inlines: [{ text: txt }] });
              return;
            }
            if (f.nodeType !== 1) return;
            const filho = f as HTMLElement;
            const tf = filho.tagName.toLowerCase();
            if (tf === "ul") pushList(filho, false);
            else if (tf === "ol") pushList(filho, true);
            else pushLeaf(filho, "quote", LISTA_TAGS);
          });
          break;
        }
        case "hr":
          out.push({ kind: "hr" });
          break;
        case "pre":
          out.push({ kind: "code", text: el.textContent ?? "" });
          break;
        case "ul":
          pushList(el, false);
          break;
        case "ol":
          pushList(el, true);
          break;
        default:
          // AQUI mora a correção do aninhamento (ver o cabeçalho da função): um elemento com
          // BLOCO dentro não é folha de texto. Tratá-lo como folha concatenava o conteúdo de
          // todos os blocos internos sem separador nenhum.
          if (temBlocoDentro(el)) walk(el);
          else pushLeaf(el, "p");
      }
    });
  };

  walk(root);
  return out;
}

/** As duas pontas juntas — é o que o editor chama ao salvar. */
export const domToMd = (root: HTMLElement): string => blocksToMd(domToBlocks(root));
