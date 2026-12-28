// src/features/tasks/sectionId.ts — id opaco de seção de Tarefas, gerado no CLIENTE (0025,
// docs/ENCRYPTION.md). Mesmo padrão de ShelfManager (src/features/source/SourcePage.tsx) pra
// estantes de Livros: o cliente cria o id, o servidor reaproveita tal como veio — nunca troca por
// outro. É isso que torna "renomear" seguro (o id não muda, só o rótulo) e evita órfão (o item
// aponta pro id, que sobrevive a qualquer edição do nome).
//
// Compartilhado entre TasksBoard.tsx (cria/apaga seção no quadro) e SourceLinks.tsx (cria a seção
// "de bandeja" ao vincular uma fonte às Tarefas) — as duas precisam gerar o MESMO formato de id.

export interface TaskSection {
  id: string;
  label: string;
}

export function newClientSectionId(): string {
  return `sec${Math.random().toString(36).slice(2, 10)}`;
}
