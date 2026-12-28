// Mobile top row: Search on the left; Notebook, Areas and Settings on the right, above the screen's large title (the iPhone
// large title pattern). No brand and no border: the screen title already says where the person is. On desktop
// navigation is the SideNav. The row stays pinned at the top while scrolling (otherwise Search and Settings left
// with the page); at rest at the top it is transparent, and only gets the bottom bar's glass when there is content
// passing behind it. When the screen's large title (the <h1> of <main>) passes under it, the same title appears
// small in the center, as on iPhone. Hiding the bar on scroll (Twitter) was considered and left out: here the
// person checks items in the middle of the list, and a bar that vanishes and returns moves on its own.

import { useEffect, useRef, useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AreasNavIcon, NotebookNavIcon, SettingsNavIcon } from "./NavIcons";
import { useUIStore } from "@/lib/store";
import { SearchGlyph } from "./GlobalSearch";
import { notifyWritingHome } from "@/features/writing/writingEntry";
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
  // The <h1> may appear later (screen loading) or change without the route changing: the MutationObserver only
  // searches again and swaps the observed target when it actually changes.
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
      {/* Repeats the <h1>, which remains the title for screen readers. */}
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
        to="/writing"
        className="eut-nav-tool eut-nav-writing"
        aria-label={t("writing.title")}
        title={t("writing.title")}
        activeProps={{ className: "active" }}
        onClick={notifyWritingHome}
      >
        <NotebookNavIcon size={21} />
      </Link>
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
