import styles from "./source.module.css";
import { displaySourceTitle } from "@/lib/sourceTitle";
import "./share.css";
// SourcePage: apresentação da fonte; operações continuam nos hooks compartilhados.
import { useParams, useNavigate, Navigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useSources, useSetSourceToday } from "@/lib/sources";
import { useState } from "react";
import { TasksBoard } from "@/features/tasks/TasksBoard";
import { CalendarView } from "@/features/calendar/CalendarView";
import { PlannerView } from "@/features/planner/PlannerView";
import { TimetableView } from "@/features/timetable/TimetableView";
import { SHAREABLE_TYPES } from "@shared/types";
import { isRetiredSource } from "@shared/retiredTools";
import { SINGLETON_TYPES as SOURCE_SINGLETON_TYPES } from "@shared/templates";
import { SourceIcon } from "@/components/SourceIcon";
import { PeopleGlyph } from "@/components/PeopleGlyph";
import { ObjectMenu } from "@/components/ObjectMenu";
import { SourceLinks } from "./SourceLinks";
import { SourceEditor } from "@/features/areas/AreaManagement";
import { SharePanel, SourceCopyPanel } from "./SharePanel";
import { ListSource } from "./ListSource";
import { NoteSource } from "./NoteSource";
import { RhythmSource } from "./RhythmSource";
import { ShoppingSource } from "./ShoppingSource";
import { SharedItemAssignees } from "./SharedItemAssignees";
import { useListConnection } from "@/lib/lists";
import { useShoppingConnection } from "@/lib/shopping";
import { useRhythmConnection } from "@/lib/rhythm";
import { ReplicaSyncStatus, type RecoverableReplicaRuntime } from "@/features/local/ReplicaRecovery";
import { AppBackButton } from "@/components/AppBackButton";
import { sourceBackFallback } from "@/lib/navigationBack";
import { useOnboardingAction } from "@/features/onboarding/actionContext";

export function SourcePage() {
  const { t } = useTranslation();
  const onboardingAction = useOnboardingAction();
  const params = useParams({ from: "/source/$sourceId" });
  const navigate = useNavigate();
  const sources = useSources();
  const setToday = useSetSourceToday();
  const [shareOpen, setShareOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const listConnection = useListConnection();
  const shoppingConnection = useShoppingConnection();
  const rhythmConnection = useRhythmConnection();

  const source = sources.data?.find((s) => s.id === params.sourceId) ?? null;

  if (sources.isLoading) return null;
  if (!source) {
    return (
      <div className={`${styles.page} eut-source-page`}>
        <p className="src-stub">{t("source.empty")}</p>
      </div>
    );
  }

  const color = source.color ?? "var(--accent)";
  const recoverable = (
    {
      list: listConnection,
      shopping: shoppingConnection,
      rhythm: rhythmConnection,
    } as const
  )[source.type as "list" | "shopping" | "rhythm"];

  // O pool do Agora é gerido DENTRO do /now (BRIEF 2026-07-07); esta rota genérica virava
  // tela morta com checkboxes sem ação — bookmark antigo cai no lugar certo.
  // Ferramenta que saiu na reforma (shared/retiredTools.ts): link antigo cai no Hoje.
  if (isRetiredSource(source)) return <Navigate to="/" replace />;
  if (source.type === "picker") return <Navigate to="/now" replace />;

  // Fase 2 do fim do Editar (2026-07-25): nenhuma fonte recebe mais editMode — cada uma
  // gerencia os próprios itens no lugar deles (✎/✕ na linha, disclosure pro estrutural).
  const renderBody = () => {
    switch (source.type) {
      case "list":
        return <ListSource source={source} />;
      case "tasks":
        return <TasksBoard source={source} />;
      case "rhythm":
        return <RhythmSource source={source} />;
      case "shopping":
        return <ShoppingSource source={source} />;
      case "calendar":
        return <CalendarView sourceId={source.id} />;
      case "planner":
        return <PlannerView source={source} />;
      case "timetable":
        return <TimetableView source={source} />;
      case "note":
        return <NoteSource key={source.id} source={source} />;
      default:
        return <p className="src-stub">{t("source.empty")}</p>;
    }
  };

  const shareable = (SHAREABLE_TYPES as string[]).includes(source.type);
  const isShared = !!source.shared_role; // dono-com-membros ('owner') OU convidado ('member')
  const canDuplicate = source.shared_role === "member" || !SOURCE_SINGLETON_TYPES.includes(source.type);
  // toggle "no Hoje" (0013, teste geral): só nos tipos que o Hoje espelha (picker/note ficam fora)
  const mirrors = ["list", "tasks", "rhythm", "calendar", "shopping", "timetable", "planner"].includes(source.type);
  const inToday = !source.hide_today;
  // O tipo só aparece acima do título quando diz algo novo ("Compras" sobre "Mercado", não "Treino" sobre "Treino").
  const typeName = t(`source.type.${source.type}`);
  const typeLabel =
    typeName.trim().toLocaleLowerCase() === displaySourceTitle(source, t).trim().toLocaleLowerCase() ? "" : typeName;

  return (
    <div className={`${styles.page} eut-source-page`} data-source-type={source.type}>
      {/* O Ritmo é destino da barra de navegação: não tem de onde voltar. */}
      {source.type !== "rhythm" && (
        <AppBackButton fallbackTo={sourceBackFallback(source.category_ids)} className="src-back">
          <span className="src-back-arrow">←</span>
          {t("common.back")}
        </AppBackButton>
      )}

      <div className="src-header" style={{ "--c": color } as React.CSSProperties}>
        <span className="src-icon" style={{ color }}>
          <SourceIcon type={source.type} size={23} />
        </span>
        <div className="src-header-body">
          <div className="src-title" role="heading" aria-level={1}>
            {displaySourceTitle(source, t)}
          </div>
          {(typeLabel || isShared) && (
            <div className="src-type">
              <span className="src-type-name">{typeLabel}</span>
              {isShared && (
                <span className="src-shared-mark eut-shared-mark" title={t("share.sharedMark")}>
                  <PeopleGlyph size={13} />
                  {t("share.sharedMark")}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="src-header-actions">
          {/* Sorteio é NAVEGAÇÃO de conteúdo, como a Grade abaixo — e é ação da TELA, então mora
              no cabeçalho (REGRAS_DE_TELA §2). Na barra de controle ele comia a largura da faixa
              de seções, que ficava espremida em 121px mesmo numa tela de 1920px. O board entrega
              o botão neste slot por portal; sem slot (nenhum quadro de Tarefas fora destas duas
              rotas) ele volta sozinho pra barra. */}
          {source.type === "tasks" && <div id="tasks-hdr-draw" />}
          {/* Consolidação (defeito #1, 390×844): "No Hoje"/"Compartilhar"/"Opções" eram
              pílulas empilhando fileiras inteiras de chrome antes de qualquer conteúdo —
              nenhuma delas é conteúdo, são estado/gestão da fonte. Igual ao resto do app desde o
              fim do modo Editar (2026-07-25), gestão mora no ⋯ único; mesma régua nos 10 tipos. */}
          {/* 0020: os dois LUGARES da fonte (Caderno / Tarefas), como ícones ao lado do ⋯: numa
              fila própria empurravam o conteúdo para baixo. A porta de criar o vínculo vive só aqui. */}
          {!onboardingAction && <SourceLinks source={source} />}
          <ObjectMenu ariaLabel={t("source.options")}>
            {(close) => (
              <>
                {/* "No Hoje" (teste geral 2026-07): você escolhe o que espelha no SEU Hoje —
                    vale também pra fonte compartilhada (não mexe no Hoje do dono). */}
                {mirrors && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    disabled={setToday.isPending}
                    onClick={() => {
                      setToday.mutate({ id: source.id, show: !inToday });
                      close();
                    }}
                  >
                    {inToday ? `✓ ${t("source.inToday")}` : t("source.inToday")}
                  </button>
                )}
                {shareable && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      setShareOpen((v) => !v);
                      setOptionsOpen(false);
                      close();
                    }}
                  >
                    {/* FB4: uma vez compartilhada (há membros), o item vira "Membros" p/ o dono
                        também — gerir/remover deixa de se esconder atrás de "Compartilhar". */}
                    {isShared ? t("share.members") : t("share.share")}
                  </button>
                )}
                <button
                  type="button"
                  className="eut-omenu-item"
                  role="menuitem"
                  onClick={() => {
                    setOptionsOpen((v) => !v);
                    setShareOpen(false);
                    close();
                  }}
                >
                  {t("source.options")}
                </button>
                {/* Gerir a fonte (nome, cor, Áreas, arquivar, excluir) por dentro dela, com o mesmo
                    editor de Áreas: antes só dava para excluir indo até lá. */}
                {source.shared_role !== "member" && (
                  <button
                    type="button"
                    className="eut-omenu-item"
                    role="menuitem"
                    onClick={() => {
                      setEditing(true);
                      close();
                    }}
                  >
                    {t("areas.manage.editSource")}
                  </button>
                )}
              </>
            )}
          </ObjectMenu>
        </div>
      </div>

      {recoverable && (
        <ReplicaSyncStatus
          runtime={recoverable.runtime as unknown as RecoverableReplicaRuntime | null}
          state={recoverable.state}
          name={source.title}
        />
      )}

      {shareOpen && shareable && <SharePanel source={source} onLeave={() => void navigate({ to: "/areas" })} />}
      {editing && (
        <SourceEditor
          source={source}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
          onDeleted={() => {
            setEditing(false);
            void navigate({ to: "/areas", replace: true });
          }}
        />
      )}
      {optionsOpen && <SourceCopyPanel source={source} allowDuplicate={canDuplicate} />}

      {renderBody()}
      <SharedItemAssignees source={source} />
    </div>
  );
}
