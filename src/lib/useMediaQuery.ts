// src/lib/useMediaQuery.ts: media query as React state.
//
// It exists because there are cases where the difference between screens is NOT style but COMPONENT: on mobile the
// Tasks section selector is a vertical menu, on desktop it is a row of pills. Solving this with CSS alone would
// require mounting both in the DOM and hiding one, and then the screen reader announces the section list twice.
// Here only one of the two ever exists.
//
// Usage rule: a media query decides the COMPONENT. Spacing, target size and line breaks stay in CSS (tasks.css and
// the like), which is where they read best.

import { useEffect, useState } from "react";

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    // environment without matchMedia (test in node, render outside the browser): assume the wide case, which is the
    // full layout, never the cut-down one
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(query);
    const onChange = () => {
      setMatches(mq.matches);
    };
    onChange(); // the query may have changed between the first render and the effect
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
    };
  }, [query]);

  return matches;
}
