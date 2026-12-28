// Fileira de cima do celular: Busca à esquerda, Áreas e Ajustes à direita, acima do título grande da tela
// (o padrão de título grande do iPhone). Sem marca e sem borda: o título da tela já diz onde a
// pessoa está. No desktop a navegação é a SideNav.
// A fileira fica presa no topo ao rolar (senão Busca e Ajustes sumiam com a página); parada no
// topo é transparente, e só ganha o vidro da barra de baixo quando há conteúdo passando por trás.
// Quando o título grande da tela (o <h1> do <main>) passa por baixo dela, o mesmo título aparece
// pequeno no centro, como no iPhone. Esconder a barra ao rolar (Twitter) foi considerado e ficou de
// fora: aqui a pessoa marca no meio da lista, e barra que some e volta se mexe
// sozinha.

import { useEffect, useRef, useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AreasNavIcon, SettingsNavIcon } from "./NavIcons";
import { useUIStore } from "@/lib/store";
import { SearchGlyph } from "./GlobalSearch";
import "./nav.css";

export function TopNav() {
  const { t } = useTranslation();
  const setSearchOpen = useUIStore((s) => s.setSearchOpen);
  const [scrolled, setScrolled] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const bar = useRef<HTMLElement>(null);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 2);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);
  // O <h1> pode nascer depois (tela carregando) ou trocar sem mudar a rota: o MutationObserver só
  // re-procura e troca o alvo observado quando ele de fato muda.
  useEffect(() => {
    const main = document.getElementById("eut-main");
    if (!main) return;
    let heading: HTMLElement | null = null;
    let io: IntersectionObserver | null = null;
    const watch = () => {
      const next = main.querySelector<HTMLElement>("h1");
      if (next === heading) return;
      io?.disconnect();
      heading = next;
      setTitle(null);
      if (!heading) return;
      const height = bar.current?.offsetHeight ?? 44;
      io = new IntersectionObserver(
        ([entry]) => {
          setTitle(entry.isIntersecting ? null : heading?.textContent?.trim() || null);
        },
        { rootMargin: `-${height}px 0px 0px 0px` },
      );
      io.observe(heading);
    };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(main, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      io?.disconnect();
    };
  }, [pathname]);
  return (
    <nav ref={bar} className="eut-topnav" data-scrolled={scrolled ? "1" : "0"}>
      {/* Repete o <h1>, que continua sendo o título para leitor de tela. */}
      <span className="eut-topnav-title" data-visible={title ? "1" : "0"} aria-hidden="true">
        {title}
      </span>
      <button
        type="button"
        className="eut-nav-tool eut-nav-search"
        aria-label={t("search.title")}
        title={t("search.title")}
        onClick={() => setSearchOpen(true)}
      >
        <SearchGlyph size={21} />
      </button>
      <Link
        to="/areas"
        className="eut-nav-tool eut-nav-areas"
        aria-label={t("nav.areas")}
        title={t("nav.areas")}
        activeProps={{ className: "active" }}
      >
        <AreasNavIcon size={21} />
      </Link>
      <Link
        to="/settings"
        className="eut-nav-tool eut-nav-settings"
        aria-label={t("nav.settings")}
        title={t("nav.settings")}
        activeProps={{ className: "active" }}
      >
        <SettingsNavIcon />
      </Link>
    </nav>
  );
}
