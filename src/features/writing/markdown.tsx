// src/features/writing/markdown.tsx — markdown-lite do Caderno. O corpo é DADO DO USUÁRIO
// (CONTRACTS §8): o render constrói ELEMENTOS React — nunca HTML string, nunca
// dangerouslySetInnerHTML. Isso é o que faz `<script>` digitado pela pessoa sair como TEXTO.
//
// Blocos: # ## ### · - lista · 1. numerada · - [ ] tarefa · > citação · ``` código · --- régua
// Inline: **negrito** · *itálico* · ***os dois*** · `código` · [texto](url) · URL solta
//
// Regra que amarra este arquivo ao mdedit.ts: todo gesto da toolbar/atalho tem que ter um branch
// AQUI. Se um botão produz sintaxe que este parser não conhece, a pessoa aperta e vê o caractere
// cru na tela — que é exatamente o bug que originou esta rodada.

import { Fragment, type ReactNode } from "react";

/** Protocolos que viram link. Navegadores IGNORAM controle e espaço DENTRO do esquema, então
 *  "java\tscript:alert(1)" executa de verdade. A sonda usa lista BRANCA — tira tudo que não pode
 *  fazer parte de um esquema — em vez de tentar enumerar os invisíveis, que é a lista que sempre
 *  esquece um. Sem esquema reconhecido devolve null e o texto sai verbatim (§8), nunca um <a>. */
export function safeHref(raw: string): string | null {
  const s = raw.trim();
  const probe = s.replace(/[^a-zA-Z0-9+\-.:\/@]/g, "").toLowerCase();
  return /^(https?:\/\/|mailto:)/.test(probe) ? s : null;
}

function link(href: string, label: string, key: number): ReactNode {
  const safe = safeHref(href);
  if (!safe) return <Fragment key={key}>{label}</Fragment>;
  return (
    <a key={key} href={safe} target="_blank" rel="noopener noreferrer nofollow">
      {label}
    </a>
  );
}

/** Um scanner ordenado, não um split com alternação: com seis padrões a precedência vira
 *  armadilha (o `*` do itálico come o `**` do negrito, a crase come o resto). A ordem abaixo é
 *  parte do contrato — código primeiro (conteúdo não é reprocessado), `***` antes de `**`, `**`
 *  antes de `*`, autolink por último. */
const INLINE = [
  { re: /^`([^`]+)`/, node: (m: RegExpExecArray, k: number) => <code key={k}>{m[1]}</code> },
  { re: /^\[([^\]\n]*)\]\(([^)\s]+)\)/, node: (m: RegExpExecArray, k: number) => link(m[2]!, m[1] || m[2]!, k) },
  {
    re: /^\*\*\*([^*\n]+)\*\*\*/,
    node: (m: RegExpExecArray, k: number) => (
      <strong key={k}>
        <em>{m[1]}</em>
      </strong>
    ),
  },
  { re: /^\*\*([^*\n]+)\*\*/, node: (m: RegExpExecArray, k: number) => <strong key={k}>{m[1]}</strong> },
  { re: /^\*([^*\n]+)\*/, node: (m: RegExpExecArray, k: number) => <em key={k}>{m[1]}</em> },
  { re: /^(https?:\/\/[^\s<>()[\]]+)/, node: (m: RegExpExecArray, k: number) => link(m[1]!, m[1]!, k) },
] as const;

function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = "";
  let i = 0;
  const flush = () => {
    if (buf) {
      out.push(<Fragment key={out.length}>{buf}</Fragment>);
      buf = "";
    }
  };

  while (i < text.length) {
    const rest = text.slice(i);
    let hit = false;
    for (const rule of INLINE) {
      const m = rule.re.exec(rest);
      if (m) {
        flush();
        out.push(rule.node(m, out.length));
        i += m[0].length;
        hit = true;
        break;
      }
    }
    if (!hit) {
      buf += text[i];
      i += 1;
    }
  }
  flush();
  return out;
}

/** Item de lista já classificado — `line` é o índice no corpo, que o checkbox usa pra saber
 *  qual linha alternar sem depender de casar o texto. */
interface ListItem {
  task: boolean;
  checked: boolean;
  text: string;
  line: number;
}

export interface MarkdownOpts {
  /** Clique no checkbox do modo leitura. Sem isto, as tarefas renderizam desabilitadas. */
  onToggleTask?: (lineIndex: number) => void;
}

export function renderMarkdownLite(body: string, opts?: MarkdownOpts): ReactNode[] {
  const out: ReactNode[] = [];
  let para: string[] = [];
  let list: ListItem[] = [];
  let ordered = false;
  let quote: string[] = [];
  let code: string[] | null = null;

  const flushPara = () => {
    if (!para.length) return;
    out.push(
      <p key={out.length}>
        {para.map((line, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {renderInline(line)}
          </Fragment>
        ))}
      </p>,
    );
    para = [];
  };

  const flushList = () => {
    if (!list.length) return;
    const items = list.map((it) => (
      <li key={it.line} className={it.task ? "wr-task" : undefined}>
        {it.task ? (
          <>
            <button
              type="button"
              className="wr-task-box"
              role="checkbox"
              aria-checked={it.checked}
              aria-label={it.text}
              disabled={!opts?.onToggleTask}
              // o .wr-read inteiro entra em edição no clique — sem isto, marcar a tarefa
              // abriria o editor junto e a pessoa perderia o modo leitura a cada toque
              onClick={(e) => {
                e.stopPropagation();
                opts?.onToggleTask?.(it.line);
              }}
            >
              {it.checked ? "✓" : ""}
            </button>
            <span className={it.checked ? "wr-task-done" : undefined}>{renderInline(it.text)}</span>
          </>
        ) : (
          renderInline(it.text)
        )}
      </li>
    ));
    out.push(ordered ? <ol key={out.length}>{items}</ol> : <ul key={out.length}>{items}</ul>);
    list = [];
    ordered = false;
  };

  const flushQuote = () => {
    if (!quote.length) return;
    out.push(
      <blockquote key={out.length}>
        {quote.map((l, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {renderInline(l)}
          </Fragment>
        ))}
      </blockquote>,
    );
    quote = [];
  };

  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  // for clássico, não forEach: o TypeScript não rastreia mutação de `code` dentro de um callback
  // e passaria a tratá-lo como `never` depois do laço.
  const srcLines = body.split("\n");
  for (let idx = 0; idx < srcLines.length; idx += 1) {
    const line = srcLines[idx]!;
    // bloco de código: tudo dentro sai CRU, sem parse inline
    if (/^```/.test(line)) {
      if (code === null) {
        flushAll();
        code = [];
      } else {
        out.push(
          <pre key={out.length}>
            <code>{code.join("\n")}</code>
          </pre>,
        );
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    // tarefa ANTES do bullet genérico, senão "- [ ] x" vira item comum com "[ ]" no texto
    const task = /^\s*[-*+]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const num = /^\s*(\d+)\.\s+(.*)$/.exec(line);
    const quoteLine = /^>\s?(.*)$/.exec(line);
    const rule = /^\s*([-*_])\1{2,}\s*$/.test(line);

    if (rule) {
      flushAll();
      out.push(<hr key={out.length} />);
    } else if (heading) {
      flushAll();
      const Tag = (["h1", "h2", "h3"] as const)[heading[1]!.length - 1]!;
      out.push(<Tag key={out.length}>{renderInline(heading[2]!)}</Tag>);
    } else if (task) {
      flushPara();
      flushQuote();
      if (list.length && ordered) flushList();
      list.push({ task: true, checked: task[1] !== " ", text: task[2]!, line: idx });
    } else if (num) {
      flushPara();
      flushQuote();
      if (list.length && !ordered) flushList();
      ordered = true;
      list.push({ task: false, checked: false, text: num[2]!, line: idx });
    } else if (bullet) {
      flushPara();
      flushQuote();
      if (list.length && ordered) flushList();
      list.push({ task: false, checked: false, text: bullet[1]!, line: idx });
    } else if (quoteLine) {
      flushPara();
      flushList();
      quote.push(quoteLine[1]!);
    } else if (line.trim() === "") {
      flushAll();
    } else {
      flushList();
      flushQuote();
      para.push(line);
    }
  }

  // bloco de código aberto e nunca fechado: mostra o que tem em vez de engolir o texto
  if (code !== null)
    out.push(
      <pre key={out.length}>
        <code>{code.join("\n")}</code>
      </pre>,
    );
  flushAll();
  return out;
}
