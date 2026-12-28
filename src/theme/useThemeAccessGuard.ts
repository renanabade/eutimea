// src/theme/useThemeAccessGuard.ts — QUANDO O ACESSO A UM TEMA PREMIUM ACABA.
//
// Cancelar o plano não pode ser um susto silencioso nem um privilégio esquecido. As duas saídas
// fáceis são ruins:
//
//   • deixar o tema aplicado pra sempre = o paywall não existe, e a pessoa fica num estado
//     estranho — usando um tema que o seletor recusa;
//   • trocar sem dizer nada = a pessoa abre o app e ele está com outra cara, sem explicação.
//
// Então: cai pro tema padrão (Tinta) e Ajustes mostra uma linha discreta contando o que houve. A
// marca é local ao aparelho e some assim que a pessoa escolhe qualquer tema — ela é um aviso, não
// um estado do produto.
//
// O CLAIM não é tocado por nada disto: quem tem direito adquirido de Jade/Ametista nunca entra
// aqui, porque `canUseTheme` já responde que pode.

import { useEffect } from "react";
import { canUseTheme } from "@shared/themes";
import { useAuth, useUpdateMe } from "@/lib/auth";
import { usePremium } from "@/lib/assistant";
import { useUIStore } from "@/lib/store";
import { DEFAULT_THEME } from "./applyTheme";
import { useLocalSession } from "@/lib/sessionMode";

export function useThemeAccessGuard(): void {
  const localSession = useLocalSession();
  const { data: user } = useAuth();
  const premium = usePremium();
  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);
  const setThemeLost = useUIStore((s) => s.setThemeLost);
  const updateMe = useUpdateMe();

  useEffect(() => {
    // Enquanto qualquer das duas respostas não chegou, NÃO decide. Um estado de carregamento
    // tratado como "não pode" tiraria o tema de quem tem direito, a cada carga da página.
    if (!user || premium.loading || localSession) return;
    if (canUseTheme(theme, { claims: user.theme_claims ?? [], premiumThemes: premium.themes })) return;

    // pelo store, não direto no localStorage: Ajustes precisa RE-RENDERIZAR quando isto acontece,
    // e ele quase sempre já está montado quando o guard decide.
    setThemeLost(theme);
    setTheme(DEFAULT_THEME);
    // persiste pra conta não voltar ao tema bloqueado no próximo aparelho. Tinta é livre, então o
    // gate do servidor aceita; se a escrita falhar, o local já caiu e nada fica inconsistente.
    updateMe.mutate({ theme: DEFAULT_THEME });
    // `updateMe` é estável o bastante (mutação do TanStack) e ficar fora das deps evita re-disparo
    // a cada render; o efeito é idempotente de todo jeito — depois da queda, `canUseTheme` passa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, premium.loading, premium.themes, theme, setTheme, setThemeLost, localSession]);
}
