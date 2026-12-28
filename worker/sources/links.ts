/** Remapeia a estrutura local das seções ao clonar um quadro de Tarefas.
 *
 * `section_links` aponta para Áreas e só precisa trocar a chave da seção aqui. Já
 * `section_source_links` aponta para outras fontes: quando o alvo também entrou no clone, o valor
 * deve seguir o `sourceIdMap`. Um alvo externo só pode sobreviver numa duplicação dentro da mesma
 * conta; em cópia entre contas, omitir a entrada evita persistir um ID estrangeiro que nunca será
 * resolvido pelo destinatário.
 */
export function remapClonedSectionLinks(
  config: Record<string, unknown>,
  sectionIdMap: ReadonlyMap<string, string>,
  sourceIdMap: ReadonlyMap<string, string>,
  preserveExternalSourceLinks: boolean,
): void {
  for (const linkKey of ["section_links", "section_source_links"] as const) {
    const raw = config[linkKey];
    if (!raw || typeof raw !== "object") continue;
    const remapped: Record<string, unknown> = {};
    for (const [oldKey, value] of Object.entries(raw as Record<string, unknown>)) {
      const newKey = sectionIdMap.get(oldKey) ?? oldKey;
      if (linkKey === "section_links") {
        remapped[newKey] = value;
        continue;
      }
      const clonedTarget = typeof value === "string" ? sourceIdMap.get(value) : undefined;
      if (clonedTarget) remapped[newKey] = clonedTarget;
      else if (preserveExternalSourceLinks) remapped[newKey] = value;
    }
    config[linkKey] = remapped;
  }
}
