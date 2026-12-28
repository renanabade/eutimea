// src/lib/accountIdSet.ts — um conjunto de IDs guardado POR CONTA no localStorage, reativo.
//
// É a máquina que estava inteira dentro de todayPins.ts (N27). Quando o Hoje ganhou o segundo
// conjunto do mesmo feitio (os cards recolhidos), copiar as ~70 linhas teria criado dois lugares
// pra consertar o mesmo bug de cache. Então a máquina saiu daqui de dentro e as duas preferências
// passam a ser uma chamada de fábrica.
//
// O contrato que ela guarda:
//   • chave por conta (`eut:<nome>:<uid>`), mesmo pacto do usePersisted/useLearned;
//   • snapshot com REFERÊNCIA estável — useSyncExternalStore re-renderiza pra sempre se receber
//     um Set novo a cada chamada, e a referência só troca quando o conteúdo muda de verdade;
//   • outra aba mexeu (evento `storage`) → invalida aquela conta e re-renderiza;
//   • localStorage indisponível (aba privada) → a sessão ainda reflete a escolha, sem persistir.
//
// É PREFERÊNCIA DE INTERFACE, nunca dado do usuário: não decide conclusão, não vira placar, e
// sumir daqui não perde nada de ninguém.

import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "@/lib/auth";

const EMPTY: ReadonlySet<string> = new Set();

export interface AccountIdSet {
  pinnedIds: ReadonlySet<string>;
  has: (id: string) => boolean;
  toggle: (id: string) => void;
}

export function createAccountIdSet(name: string) {
  const prefix = `eut:${name}:`;
  const keyFor = (uid: string) => `${prefix}${uid}`;

  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  const subscribe = (cb: () => void) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  };

  const cache = new Map<string, Set<string>>();

  function readLS(uid: string): Set<string> {
    try {
      const raw = localStorage.getItem(keyFor(uid));
      if (!raw) return new Set();
      const arr = JSON.parse(raw) as unknown;
      return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === "string")) : new Set();
    } catch {
      return new Set();
    }
  }

  function snapshot(uid: string): Set<string> {
    let s = cache.get(uid);
    if (!s) {
      s = readLS(uid);
      cache.set(uid, s);
    }
    return s;
  }

  function write(uid: string, next: Set<string>) {
    cache.set(uid, next);
    try {
      localStorage.setItem(keyFor(uid), JSON.stringify([...next]));
    } catch {
      /* sem persistência (modo privado); a sessão ainda reflete a escolha */
    }
    emit();
  }

  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key && e.key.startsWith(prefix)) {
        cache.delete(e.key.slice(prefix.length));
        emit();
      }
    });
  }

  /** O hook da preferência. Só roda LOGADO (mesmo pacto do usePersisted). */
  function useSet(): AccountIdSet {
    const { data: me } = useAuth();
    const uid = me?.id ?? "anon";
    const pinnedIds = useSyncExternalStore(
      subscribe,
      () => snapshot(uid),
      () => EMPTY as Set<string>, // boot/SSR — sem localStorage
    );
    const toggle = useCallback(
      (id: string) => {
        const next = new Set(snapshot(uid));
        if (next.has(id)) next.delete(id);
        else next.add(id);
        write(uid, next);
      },
      [uid],
    );
    const has = useCallback((id: string) => pinnedIds.has(id), [pinnedIds]);
    return { pinnedIds, has, toggle };
  }

  // `read`/`set` existem pro teste alcançar a máquina sem montar React.
  return { useSet, read: snapshot, write, keyFor };
}
