import "./MasonryGrid.css";
// src/components/MasonryGrid.tsx — grade que EMPACOTA por coluna (masonry): cada card começa
// logo abaixo do anterior da SUA coluna, sem esperar a linha do vizinho mais alto (pedido do
// 2026-07-02: "esses gaps deixam tudo desorganizado; temos que aproveitar o espaço").
//
// Técnica: grid com linhas finas (4px, row-gap 0) + cada item recebe grid-row span calculado
// da altura real do conteúdo (+ um respiro igual ao column-gap). A ordem do DOM continua
// mandando (prioridade lê da esquerda pra direita no topo). ResizeObserver re-espaça quando
// o conteúdo muda (marcar, quick-add, fonte carregando); MutationObserver cobre cards que
// nascem depois (ex.: agenda esperando o fetch). Filho que renderiza null não ocupa célula
// (wrapper :empty é display:none no CSS).
//
// Arrastar usa pointer events, não o drag-and-drop do HTML: no toque o `drop` nativo muitas vezes
// nem dispara e o card voltava pro lugar. Mouse e toque arrastam só pela alça ([data-drag-handle]).
// "Segurar o card em qualquer ponto" foi tentado e saiu: o dedo parado ao rolar virava arraste, a
// página travava e descia sozinha, e o toque demorado não marcava. No toque, a alça também pede um
// instante segurada (HOLD): encostar nela de passagem, rolando, movia o card sem querer.

import {
  Children,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

const ROW = 4; // px — passo da quantização (jitter máximo entre cards da mesma coluna)
const SLOP = 4; // px — na alça, começa a arrastar ao se mover
const HOLD = 260; // ms — no toque, quanto segurar a alça antes de o card soltar do lugar
const TOUCH_SLOP = 8; // px — mexer mais que isso antes do HOLD é rolagem, não arraste
const EDGE = 64; // px — perto da borda da tela, a página rola sozinha durante o arraste

export function reorderMasonryIds(ids: readonly string[], sourceId: string, targetId: string): string[] {
  const from = ids.indexOf(sourceId);
  const target = ids.indexOf(targetId);
  if (from < 0 || target < 0 || from === target) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved!);
  return next;
}

type DragPoint = { x: number; y: number };
type PreviewPoint = DragPoint & { targetId: string };
type DropRect = { left: number; top: number; width: number; height: number };
type Gesture = {
  id: string;
  item: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  grabX: number;
  grabY: number;
  tx: number;
  ty: number;
  active: boolean;
  frame: number;
  cleanup: () => void;
};

export function shouldPreviewMasonryMove(
  rect: DropRect,
  point: DragPoint,
  previous: PreviewPoint | null,
  targetId: string,
): boolean {
  const toleranceX = Math.max(32, rect.width * 0.15);
  const toleranceY = Math.max(32, rect.height * 0.15);
  const inside =
    point.x >= rect.left - toleranceX &&
    point.x <= rect.left + rect.width + toleranceX &&
    point.y >= rect.top - toleranceY &&
    point.y <= rect.top + rect.height + toleranceY;
  if (!inside || previous?.targetId === targetId) return false;
  if (!previous) return true;
  return Math.hypot(point.x - previous.x, point.y - previous.y) >= 24;
}

export function nearestMasonryTarget(
  cards: readonly { id: string; rect: DropRect }[],
  point: DragPoint,
  sourceId: string,
): string | null {
  let nearest: { id: string; distance: number } | null = null;
  for (const card of cards) {
    if (card.id === sourceId) continue;
    const dx = Math.max(card.rect.left - point.x, 0, point.x - (card.rect.left + card.rect.width));
    const dy = Math.max(card.rect.top - point.y, 0, point.y - (card.rect.top + card.rect.height));
    const centerX = card.rect.left + card.rect.width / 2;
    const centerY = card.rect.top + card.rect.height / 2;
    const distance = Math.hypot(dx, dy) + Math.hypot(point.x - centerX, point.y - centerY) * 0.001;
    if (!nearest || distance < nearest.distance) nearest = { id: card.id, distance };
  }
  return nearest?.id ?? null;
}

export function MasonryGrid({
  className,
  children,
  itemIds,
  onReorder,
  canReorder,
}: {
  className: string;
  children: ReactNode;
  itemIds?: readonly string[];
  onReorder?: (sourceId: string, targetId: string) => void;
  canReorder?: (sourceId: string, targetId: string) => boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const childrenArray = Children.toArray(children);
  const entries = useMemo(
    () =>
      childrenArray.map((child, index) => ({
        id: itemIds?.[index] ?? `item-${index}`,
        child,
      })),
    [childrenArray, itemIds],
  );
  const orderKey = entries.map((entry) => entry.id).join("\u0000");
  const [visualOrder, setVisualOrder] = useState(() => entries.map((entry) => entry.id));
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const draggingRef = useRef<string | null>(null);
  const beforeMove = useRef<Map<string, DOMRect> | null>(null);
  const lastPreview = useRef<PreviewPoint | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const visualRef = useRef(visualOrder);
  visualRef.current = visualOrder;
  const idsRef = useRef<string[]>([]);
  idsRef.current = entries.map((entry) => entry.id);

  useEffect(() => {
    if (!draggingId) setVisualOrder(entries.map((entry) => entry.id));
  }, [orderKey, draggingId]);

  useLayoutEffect(() => {
    const grid = ref.current;
    const before = beforeMove.current;
    beforeMove.current = null;
    if (!grid || !before || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const item of Array.from(grid.children) as HTMLElement[]) {
      const id = item.dataset.todayCardId;
      const prior = id ? before.get(id) : null;
      if (!prior || id === gesture.current?.id) continue;
      const next = item.getBoundingClientRect();
      const dx = prior.left - next.left;
      const dy = prior.top - next.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      item.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], {
        duration: 180,
        easing: "cubic-bezier(.2,.8,.2,1)",
      });
    }
  }, [visualOrder]);

  // O card arrastado mudou de célula na prévia: reposiciona sob o dedo antes de pintar.
  useLayoutEffect(() => {
    if (gesture.current?.active) follow(gesture.current);
  }, [visualOrder]);

  useEffect(() => {
    const grid = ref.current;
    if (!grid) return;

    const relayout = () => {
      const gap = parseFloat(getComputedStyle(grid).columnGap) || 16; // respiro vertical = gap horizontal
      for (const item of Array.from(grid.children) as HTMLElement[]) {
        const card = item.firstElementChild as HTMLElement | null;
        if (!card) continue;
        const h = card.getBoundingClientRect().height;
        item.style.gridRowEnd = `span ${Math.max(1, Math.ceil((h + gap) / ROW))}`;
      }
    };

    const ro = new ResizeObserver(relayout);
    const observeCards = () => {
      ro.disconnect();
      for (const item of Array.from(grid.children)) {
        if (item.firstElementChild) ro.observe(item.firstElementChild);
      }
    };

    relayout();
    observeCards();
    const mo = new MutationObserver(() => {
      observeCards();
      relayout();
    });
    mo.observe(grid, { childList: true, subtree: true });
    window.addEventListener("resize", relayout);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", relayout);
    };
  }, []);

  const preview = (targetId: string, point: DragPoint, rect: DOMRect) => {
    const sourceId = draggingRef.current;
    if (!sourceId || sourceId === targetId) return;
    if (!shouldPreviewMasonryMove(rect, point, lastPreview.current, targetId)) return;
    const grid = ref.current;
    if (grid)
      beforeMove.current = new Map(
        Array.from(grid.children).flatMap((item) => {
          const element = item as HTMLElement;
          const id = element.dataset.todayCardId;
          return id ? [[id, element.getBoundingClientRect()] as const] : [];
        }),
      );
    lastPreview.current = { ...point, targetId };
    setVisualOrder((current) => reorderMasonryIds(current, sourceId, targetId));
  };

  const targetAt = (point: DragPoint) => {
    const grid = ref.current;
    const sourceId = draggingRef.current;
    if (!grid || !sourceId) return null;
    return nearestMasonryTarget(
      Array.from(grid.children).flatMap((item) => {
        const element = item as HTMLElement;
        const id = element.dataset.todayCardId;
        return id && canReorder?.(sourceId, id) !== false ? [{ id, rect: element.getBoundingClientRect() }] : [];
      }),
      point,
      sourceId,
    );
  };

  const follow = (g: Gesture) => {
    const rect = g.item.getBoundingClientRect();
    g.tx = g.x - g.grabX - (rect.left - g.tx);
    g.ty = g.y - g.grabY - (rect.top - g.ty);
    g.item.style.transform = `translate(${g.tx}px, ${g.ty}px)`;
  };

  const activate = (g: Gesture) => {
    g.active = true;
    lastPreview.current = null;
    draggingRef.current = g.id;
    setDraggingId(g.id);
    setVisualOrder(idsRef.current);
    navigator.vibrate?.(10);
    follow(g);
    const tick = () => {
      if (gesture.current !== g || !g.active) return;
      const step = g.y < EDGE ? -10 : g.y > window.innerHeight - EDGE ? 10 : 0;
      if (step) {
        window.scrollBy(0, step);
        follow(g);
        previewAt(g);
      }
      g.frame = requestAnimationFrame(tick);
    };
    g.frame = requestAnimationFrame(tick);
  };

  const previewAt = (g: Gesture) => {
    const point = { x: g.x, y: g.y };
    const targetId = targetAt(point);
    if (!targetId) return;
    const target = ref.current?.querySelector<HTMLElement>(`[data-today-card-id="${CSS.escape(targetId)}"]`);
    if (target) preview(targetId, point, target.getBoundingClientRect());
  };

  const finish = (g: Gesture, commit: boolean) => {
    cancelAnimationFrame(g.frame);
    g.cleanup();
    gesture.current = null;
    if (!g.active) return;
    const { item, tx, ty, id: sourceId } = g;
    item.style.transform = "";
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      item.animate([{ transform: `translate(${tx}px, ${ty}px)` }, { transform: "translate(0, 0)" }], {
        duration: 160,
        easing: "cubic-bezier(.2,.8,.2,1)",
      });
    }
    // Segurar e soltar não pode virar um toque: o clique que o navegador manda em seguida
    // marcaria a linha embaixo do dedo.
    const swallow = (event: MouseEvent) => {
      event.stopPropagation();
      event.preventDefault();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 400);
    // A prévia já mostra onde o card vai ficar; soltar grava exatamente essa posição.
    const targetId = idsRef.current[visualRef.current.indexOf(sourceId)];
    if (commit && onReorder && targetId && targetId !== sourceId && canReorder?.(sourceId, targetId) !== false) {
      onReorder(sourceId, targetId);
    }
    lastPreview.current = null;
    draggingRef.current = null;
    setDraggingId(null);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!onReorder || gesture.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    const origin = event.target as HTMLElement;
    const item = origin.closest<HTMLElement>("[data-today-card-id]");
    const id = item?.dataset.todayCardId;
    if (!item || !id) return;
    if (!origin.closest("[data-drag-handle]")) return;

    const rect = item.getBoundingClientRect();
    const g: Gesture = {
      id,
      item,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      tx: 0,
      ty: 0,
      active: false,
      frame: 0,
      cleanup: () => {},
    };
    const touch = event.pointerType !== "mouse";
    const hold = touch
      ? window.setTimeout(() => {
          if (gesture.current === g && !g.active) activate(g);
        }, HOLD)
      : 0;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== g.pointerId) return;
      g.x = e.clientX;
      g.y = e.clientY;
      if (!g.active) {
        const moved = Math.hypot(g.x - g.startX, g.y - g.startY);
        if (!touch && moved > SLOP) activate(g);
        else if (touch && moved > TOUCH_SLOP) finish(g, false);
        return;
      }
      follow(g);
      previewAt(g);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId === g.pointerId) finish(g, true);
    };
    const cancel = (e: PointerEvent) => {
      if (e.pointerId === g.pointerId) finish(g, false);
    };
    // Com o card preso ao dedo, o gesto é arraste e não rolagem. Precisa ser um listener não
    // passivo registrado ANTES do movimento: é o que impede o navegador de rolar e cancelar o toque.
    const holdScroll = (e: TouchEvent) => {
      if (g.active) e.preventDefault();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", holdScroll, { passive: false });
    g.cleanup = () => {
      window.clearTimeout(hold);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchmove", holdScroll);
    };
    gesture.current = g;
  };

  useEffect(
    () => () => {
      if (gesture.current) finish(gesture.current, false);
    },
    [],
  );

  const byId = new Map(entries.map((entry) => [entry.id, entry] as const));
  const rendered = visualOrder.flatMap((id) => {
    const entry = byId.get(id);
    return entry ? [entry] : [];
  });

  return (
    <div ref={ref} className={className} onPointerDown={onReorder ? onPointerDown : undefined}>
      {rendered.map(({ id, child }) =>
        child == null ? null : (
          <div
            key={id}
            className="eut-masonry-item"
            data-today-card-id={id}
            data-dragging={draggingId === id ? "1" : "0"}
          >
            {child}
          </div>
        ),
      )}
    </div>
  );
}
