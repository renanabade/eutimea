// shared/themes.ts — QUEM É LIVRE E QUEM É PREMIUM. Uma lista só, worker e cliente.
//
// As CHAVES são internas e históricas; os RÓTULOS visíveis vivem no i18n (settings.theme.*). Não
// renomear token — vale desde sempre (DESIGN_HOOKS), e é por isso que "Jade" é `firelink` e
// "Ametista" é `cosmos`: os nomes de tela mudaram, os identificadores ficaram.
//
// Esta lista mora em shared/ porque as duas pontas precisam dela e por motivos DIFERENTES:
//   • o worker AUTORIZA com ela (PATCH /me recusa tema Premium sem direito) — é o gate real;
//   • o cliente DESENHA com ela (selo, prévia em vez de aplicar) — e desenhar não protege nada.
// Se as duas divergirem, a tela oferece o que o servidor recusa. Uma lista, dois consumidores.

/** Livre pra qualquer conta. `tinta` é o padrão da marca (ver DEFAULT_THEME). `neutro` (Linho) e
 *  `nord` voltaram a ser livres em 2026-10-31 (#90, prévia grátis dos temas): três temas para
 *  experimentar antes do premium. */
export const FREE_THEMES = ["tinta", "neutro", "nord"] as const;

/** Premium. `firelink` (Abissal) e `cosmos` (Ametista) NASCERAM livres e viraram pagos em
 *  2026-09-03; `neutro` (Linho) fez a mesma transição em 2026-09-22. Quem já usava esses temas
 *  tem claim permanente e não perde nada (migrations/0049 e 0076).
 *
 *  A curadoria de 2026-09-03 tirou `papel` (livre) e `safira`/`granada`/`musgo` (pagos) do
 *  catálogo: eram variação de matiz sobre a mesma composição. Quem estiver num deles cai no
 *  DEFAULT_THEME pela normalizeTheme — tema removido é "desconhecido", que é o caso que ela já
 *  tratava desde o schema inicial. Não há migration: nenhuma linha de `users` precisa mudar, e
 *  os claims que sobrarem em theme_claims são inertes (canUseTheme só olha tema conhecido).
 *
 *  Temas v3 (2026-10-01): entram `aurora` e `terracota` e sai `caderno`, pela mesma regra. O
 *  Caderno sempre foi Premium e nunca teve claim, então ninguém perde direito adquirido.
 */
export const PREMIUM_THEMES = [
  "cosmos",
  "firelink",
  "mono",
  "rosa",
  "aurora",
  "terracota",
  "everforest",
  "catppuccin",
] as const;

export type FreeTheme = (typeof FREE_THEMES)[number];
export type PremiumTheme = (typeof PREMIUM_THEMES)[number];
export type KnownTheme = FreeTheme | PremiumTheme;

export const ALL_THEMES: readonly KnownTheme[] = [...FREE_THEMES, ...PREMIUM_THEMES];

export function isKnownTheme(theme: string | null | undefined): theme is KnownTheme {
  return !!theme && (ALL_THEMES as readonly string[]).includes(theme);
}

export function isPremiumTheme(theme: string | null | undefined): boolean {
  return !!theme && (PREMIUM_THEMES as readonly string[]).includes(theme);
}

/**
 * A conta pode USAR este tema?
 *
 * Duas portas, e a diferença entre elas é o coração desta rodada:
 *
 *   • CLAIM = desbloqueio PERMANENTE. É o direito adquirido de quem usava Jade/Ametista antes de
 *     eles virarem pagos. Não depende de plano, não expira, não é revogável.
 *   • FEATURE = acesso ENQUANTO o plano estiver de pé. Cancelar o plano fecha a porta — e
 *     selecionar um tema durante a assinatura NÃO cria claim, senão um mês de plano viraria
 *     direito eterno sobre o catálogo inteiro.
 */
export function canUseTheme(theme: string, opts: { claims: readonly string[]; premiumThemes: boolean }): boolean {
  if (!isKnownTheme(theme)) return false;
  if (!isPremiumTheme(theme)) return true;
  return opts.claims.includes(theme) || opts.premiumThemes;
}
