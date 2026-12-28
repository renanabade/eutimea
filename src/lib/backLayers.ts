// src/lib/backLayers.ts — o "voltar" do Android fecha a camada aberta de cima (menu, folha,
// diálogo) antes de navegar. Sem isso, voltar com um menu aberto fechava o menu E saía da tela.
// Pilha LIFO: a camada aberta por último é a primeira a fechar.

const layers: Array<() => void> = [];

/** Registra uma camada aberta; devolve a função que a retira ao fechar/desmontar. */
export function pushBackLayer(close: () => void): () => void {
  const entry = () => close();
  layers.push(entry);
  return () => {
    const index = layers.lastIndexOf(entry);
    if (index >= 0) layers.splice(index, 1);
  };
}

/** Fecha a camada de cima; `false` quando não havia nenhuma (aí o voltar navega). */
export function closeTopBackLayer(): boolean {
  const top = layers.pop();
  if (!top) return false;
  top();
  return true;
}
