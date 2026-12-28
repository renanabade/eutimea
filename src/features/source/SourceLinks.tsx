// SourceLinks — os dois vínculos da FONTE: Caderno e Tarefas.
//
// Decisão do autor (2026-07-26): "se eu clico dentro de academia, deveria ter um ícone de tarefa
// e um de caderno caso eu queira vincular aquilo" — e, quando perguntado se a Área também podia
// ter os dela: "só na fonte mesmo... quero reduzir a quantidade de opções, o usuário não quer
// ter que ficar pensando e escolher". Então a porta de CRIAR vive AQUI e só aqui.
//
// Dois estados, um toque cada:
//   sem vínculo → botão quieto. Clicou: cria (pasta de Caderno / seção de Tarefas com o nome da
//                 fonte), vincula e LEVA pra lá. Sem formulário, sem "vincular a qual?".
//   com vínculo → o mesmo botão vira o atalho (ativo, com ↗). Idempotente: nunca cria duas.
//
// Não é ação-de-estado como "No Hoje"/"No topo" (que ficam no cabeçalho): estes são LUGARES.
// Por isso moram em fila própria, logo abaixo — gramática diferente, linha diferente.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useSources, useCreateSource, useUpdateSource } from "@/lib/sources";
import { useNotePages } from "@/lib/writing";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { PenGlyph } from "@/components/PenGlyph";
import { SourceIcon } from "@/components/SourceIcon";
import type { NotePage } from "@shared/types";
import { newClientSectionId, type TaskSection } from "@/features/tasks/sectionId";
import { PRINCIPAL_TASK_SECTION_ID } from "@/features/tasks/principalSection";
import { primaryTaskSource } from "@/features/tasks/primary";
import { useActiveScenario } from "@/lib/scenarios";

type LinkableSource = { id: string; title: string; type: string; shared_role?: string };

/** Acha os vínculos DESTA fonte. Caderno: coluna `source_id` (0020). Tarefas: mapa irmão
 *  `config.section_source_links[<id da seção>] = <source_id>` (JSON, sem migração; 0025: chave
 *  por ID — antes era por nome) — a busca é por VALOR (id), então renomear a fonte não órfã o
 *  vínculo (mesma guarda do vínculo por área). */
export function useSourceLinks(source: LinkableSource) {
  const notePages = useNotePages();
  const sources = useSources();
  const activeScenario = useActiveScenario();

  const linkedFolder =
    (notePages.data ?? []).find(
      (p) =>
        p.kind === "folder" &&
        (p as NotePage & { source_id?: string | null }).source_id === source.id &&
        p.shared_role !== "member",
    ) ?? null;

  // o quadro PRIMÁRIO — o mesmo que /tasks acha-ou-cria (a regra mora em features/tasks/primary.ts).
  // Tem que ser o da rotina ATIVA: vincular uma fonte criava a seção no quadro da Rotina 1 mesmo
  // com outra rotina no ar, e a pessoa era levada pra uma seção que não existia na vista dela.
  const taskSource = primaryTaskSource(sources.data, activeScenario);
  const links = (taskSource?.config.section_source_links ?? {}) as Record<string, string>;
  const sections: TaskSection[] = Array.isArray(taskSource?.config.sections)
    ? (taskSource!.config.sections as unknown[]).filter(
        (s): s is TaskSection => !!s && typeof s === "object" && typeof (s as TaskSection).id === "string",
      )
    : [];
  // linkedSectionId é o ID (nunca exibido) — só usado pra persistir o filtro do quadro (abaixo).
  const linkedSectionId =
    Object.keys(links).find((id) => links[id] === source.id && sections.some((s) => s.id === id)) ?? null;

  return { linkedFolder, linkedSectionId, taskSource };
}

export function SourceLinks({ source }: { source: LinkableSource }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: me } = useAuth();
  const createSource = useCreateSource();
  const updateSource = useUpdateSource();
  const { linkedFolder, linkedSectionId, taskSource } = useSourceLinks(source);
  const [busy, setBusy] = useState(false);

  // um galho de outra conta não é meu pra vincular (o vínculo apontaria pra fora)
  if (source.shared_role === "member") return null;
  // vincular a fonte a ela mesma não quer dizer nada: o quadro não linka Tarefas, o caderno de
  // texto não linka Caderno. Some o botão em vez de mostrá-lo inerte.
  // O Caderno saiu na reforma (shared/retiredTools.ts): só o vínculo com Tarefas continua.
  const showCaderno = false;
  const showTarefas = source.type !== "tasks";
  if (!showCaderno && !showTarefas) return null;

  const goCaderno = async () => {
    if (busy) return;
    if (linkedFolder) {
      void navigate({ to: "/writing", search: { folder: linkedFolder.id } });
      return;
    }
    setBusy(true);
    try {
      // nome da pasta = nome da fonte (dado do usuário, nunca t()). O vínculo viaja no corpo cru
      // e o worker confere a posse da fonte (§9).
      const res = await api.post<{ page: NotePage }>("/writing", {
        kind: "folder",
        title: source.title,
        source_id: source.id,
      });
      await qc.invalidateQueries({ queryKey: ["note_pages"] });
      void navigate({ to: "/writing", search: { folder: res.page.id } });
    } finally {
      setBusy(false);
    }
  };

  const goTarefas = async () => {
    if (busy) return;
    const openBoard = (sectionId: string) => {
      // abre JÁ filtrado na seção — "abre direto a lista dela", não o quadro inteiro.
      // Mesma chave do usePersistedChoice em TasksBoard (eut:<chave>:<conta>). 0025: o valor
      // persistido é o ID (payload.section/sectionFilter passaram a ser id, nunca o nome).
      try {
        localStorage.setItem(`eut:tasks_section_filter:${me?.id ?? "anon"}`, sectionId);
      } catch {
        /* modo privado */
      }
      void navigate({ to: "/tasks" });
    };
    if (linkedSectionId) {
      openBoard(linkedSectionId);
      return;
    }
    setBusy(true);
    try {
      let board = taskSource;
      if (!board) {
        const res = await createSource.mutateAsync({
          type: "tasks",
          title: t("tasks.defaultTitle"),
          category_ids: [],
          config: { sections: [{ id: PRINCIPAL_TASK_SECTION_ID, label: t("tasks.principalSection") }] },
        });
        board = res.source;
      }
      const links = (board.config.section_source_links ?? {}) as Record<string, string>;
      const secs: TaskSection[] = Array.isArray(board.config.sections)
        ? (board.config.sections as unknown[]).filter(
            (s): s is TaskSection => !!s && typeof s === "object" && typeof (s as TaskSection).id === "string",
          )
        : [];
      const name = source.title; // dado do usuário — nunca i18n
      const existing = secs.find((s) => s.label === name);
      const sectionId = existing?.id ?? newClientSectionId();
      await updateSource.mutateAsync({
        id: board.id,
        config: {
          ...board.config,
          sections: existing ? secs : [...secs, { id: sectionId, label: name }],
          section_source_links: { ...links, [sectionId]: source.id },
        },
      });
      openBoard(sectionId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="src-links">
      {showCaderno && (
        <button
          type="button"
          className={`src-link${linkedFolder ? " is-linked" : ""}`}
          disabled={busy}
          title={linkedFolder ? t("sourceLink.cadernoOpen") : t("sourceLink.cadernoNew")}
          aria-label={linkedFolder ? t("sourceLink.cadernoOpen") : t("sourceLink.cadernoNew")}
          onClick={() => void goCaderno()}
        >
          <PenGlyph size={18} />
        </button>
      )}
      {showTarefas && (
        <button
          type="button"
          className={`src-link${linkedSectionId ? " is-linked" : ""}`}
          disabled={busy}
          title={linkedSectionId ? t("sourceLink.tarefasOpen") : t("sourceLink.tarefasNew")}
          aria-label={linkedSectionId ? t("sourceLink.tarefasOpen") : t("sourceLink.tarefasNew")}
          onClick={() => void goTarefas()}
        >
          <SourceIcon type="tasks" size={18} />
        </button>
      )}
    </div>
  );
}
