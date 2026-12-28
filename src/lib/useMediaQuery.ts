// src/lib/useMediaQuery.ts — media query como estado do React.
//
// Existe porque tem caso em que a diferença entre telas NÃO é de estilo, é de COMPONENTE: no
// celular o seletor de seção de Tarefas é um menu vertical, no desktop é uma fileira de pílulas.
// Resolver isso só com CSS exigiria montar os dois no DOM e esconder um — e aí o leitor de tela
// anuncia a lista de seções duas vezes. Aqui só um dos dois chega a existir.
//
// Regra de uso: media query decide COMPONENTE. Espaçamento, tamanho de alvo e quebra de linha
// continuam em CSS (tasks.css e afins), que é onde eles se leem melhor.

import { useEffect, useState } from "react";

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    // ambiente sem matchMedia (teste em node, render fora do navegador): assume o caso largo,
    // que é o layout completo — nunca o recorte
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(query);
    const onChange = () => {
      setMatches(mq.matches);
    };
    onChange(); // a query pode ter mudado entre o primeiro render e o efeito
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
    };
  }, [query]);

  return matches;
}
