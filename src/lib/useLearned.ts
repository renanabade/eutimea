// src/lib/useLearned.ts — "a casa não etiqueta os móveis": o ensino de uma tela APOSENTA sozinho.
//
// Conta as visitas a uma tela (localStorage, POR CONTA). Nas primeiras `after` visitas a tela está
// em modo APRENDENDO (mostra as etiquetas: legendas, descritores, frase de ensino); depois disso
// está EM CASA (as etiquetas se calam — só o conteúdo). O usuário pode reabrir o ensino a qualquer
// momento (o "?") sem zerar o aprendizado — `reveal` — ou DISPENSAR de vez ("entendi") — `dismiss`.
//
// Teste geral 2026-07: a chave era por-NAVEGADOR (`eut:learned:<tela>`) → conta nova no mesmo
// navegador herdava o "aprendido" da anterior e nunca via o ensino. Agora a chave carrega o id da
// conta (mesmo pacto do OnboardingGate: `eut:onboarded:<uid>`). Chave antiga fica órfã, inofensiva.

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";

export interface Learned {
  /** true = já aprendeu esta tela (modo "em casa"); false = ainda aprendendo. */
  learned: boolean;
  /** o usuário reabriu o ensino manualmente (o "?"). */
  reveal: boolean;
  /** mostrar o ensino AGORA = ainda aprendendo OU reabriu. */
  teaching: boolean;
  /** liga/desliga o reveal (o botão "?"). */
  toggleReveal: () => void;
  /** dispensa o ensino de vez ("entendi") — marca como aprendido sem esperar as visitas. */
  dismiss: () => void;
}

/** @param key  identificador da tela (ex.: "areas"). @param after  quantas visitas até "aprender".
 *  @param alreadyAtHome  a tela tem OUTRA prova de que a pessoa já entendeu — ex.: ela já criou
 *  áreas e fontes. Vale mais que a contagem de visitas, que é por DISPOSITIVO: trocar de celular
 *  ou limpar o navegador fazia uma conta cheia levar de novo a tela inteira de "onde eu boto
 *  isso?". Dado real não se apaga com o localStorage, então quem já mora aqui não reencontra as
 *  etiquetas nos móveis. O "?" continua reabrindo o ensino pra quem quiser. */
export function useLearned(key: string, after = 3, alreadyAtHome = false): Learned {
  // O hook só roda LOGADO (AuthGate) → o cache de /auth/me já está populado no 1º render.
  const { data: me } = useAuth();
  const storeKey = `eut:learned:${me?.id ?? "anon"}:${key}`;
  // visitas ANTES desta (lidas uma vez no mount; estável na sessão).
  const [visits] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(storeKey) ?? "0");
      return Number.isFinite(n) && n >= 0 ? n : 0;
    } catch {
      return 0;
    }
  });
  const [reveal, setReveal] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  // registra a visita atual (persiste pra próxima vez). Uma vez por montagem.
  useEffect(() => {
    try {
      localStorage.setItem(storeKey, String(visits + 1));
    } catch {
      /* localStorage indisponível (modo privado/negado) → sem persistência, tudo bem */
    }
  }, [storeKey, visits]);

  const dismiss = () => {
    setDismissed(true);
    setReveal(false);
    try {
      localStorage.setItem(storeKey, String(Math.max(after, visits + 1)));
    } catch {
      /* sem persistência, o dismiss vale só nesta sessão */
    }
  };

  const learned = dismissed || visits >= after || alreadyAtHome;
  return { learned, reveal, teaching: !learned || reveal, toggleReveal: () => setReveal((v) => !v), dismiss };
}
