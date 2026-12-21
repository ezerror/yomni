import { createContext, startTransition } from "react";

// Idle preparation has time to lay out the full scroll buffer. Only a
// foreground cold mount should prioritize the last answer over that work.
export const ColdTranscript = createContext(false);

const PRELOAD = 1000;
const RETAIN = 2000;
type Subscriber = {
  shown: boolean;
  near: boolean;
  retained: boolean;
  release: ReturnType<typeof setTimeout> | undefined;
  visible(value: boolean): void;
  height(value: number): void;
};
type Group = {
  allowed(): boolean;
  near: IntersectionObserver;
  visible?: IntersectionObserver | undefined;
  retained: IntersectionObserver;
  size: ResizeObserver;
  entries: Map<Element, Subscriber>;
  pending: Map<Element, number>;
  frame: number;
};
const groups = new WeakMap<Element, Group>();

// IntersectionObserver may have already delivered the near set while
// preparing a hidden pane. Resume it only after the selected pane paints.
const resumed = new WeakSet<Element>();
export function resumeVirtualTurns(root: Element) {
  resumed.add(root);
  const group = groups.get(root);
  if (group) schedule(group);
}

function schedule(group: Group) {
  if (group.frame || !group.pending.size || !group.allowed()) return;
  group.frame = requestAnimationFrame(() => {
    group.frame = 0;
    if (!group.allowed()) return;
    // Only offscreen preloads are spread across frames.
    let selected: Element | undefined,
      distance = Infinity;
    for (const [element, priority] of group.pending) {
      if (priority < distance) {
        selected = element;
        distance = priority;
      }
    }
    if (selected) {
      group.pending.delete(selected);
      const entry = group.entries.get(selected);
      if (entry?.near && !entry.shown) {
        entry.shown = true;
        startTransition(() => entry.visible(true));
      }
    }
    schedule(group);
  });
}

function observerGroup(root: Element): Group {
  const cached = groups.get(root);
  if (cached) return cached;
  const pane = root.closest(".conversation-pane");
  // Both the first hidden layout and a parked layout can report zero height
  // and no intersections. Do not discard the initial viewport while its
  // editor or a nested contribution is still preparing.
  // A settings or workbench page also hides the selected pane's ancestor.
  const suspended = () => (pane?.getAttribute("data-conversation-visible") === "false" ||
    !!root.closest("[hidden]")) && !!root.closest(".conversation-scroller");
  const show = (target: Element) => {
    const entry = group.entries.get(target);
    if (!entry || entry.shown) return;
    group.pending.delete(target);
    entry.shown = true;
    entry.visible(true);
  };
  const group: Group = {
    allowed: () => !pane || (pane.getAttribute("data-conversation-visible") === "true" &&
      (resumed.has(root) || pane.hasAttribute("data-conversation-reading"))),
    entries: new Map(),
    pending: new Map(),
    frame: 0,
    // Crossing the real viewport may leave the wider preload observer unchanged.
    visible: pane ? new IntersectionObserver((records) => {
      for (const record of records) if (record.isIntersecting) show(record.target);
    }, { root, rootMargin: "64px 0px" }) : undefined,
    near: new IntersectionObserver(
      (records) => {
        for (const record of records) {
          const entry = group.entries.get(record.target);
          if (!entry) continue;
          entry.near = record.isIntersecting;
          if (entry.near) {
            clearTimeout(entry.release);
            const rect = record.boundingClientRect,
              bounds = record.rootBounds;
            const distance = bounds
              ? Math.max(
                  bounds.top + PRELOAD - rect.bottom,
                  rect.top - (bounds.bottom - PRELOAD),
                  0,
                )
              : 0;
            if (distance === 0) {
              show(record.target);
            } else if (!entry.shown) {
              group.pending.set(record.target, distance);
            }
          } else group.pending.delete(record.target);
        }
        schedule(group);
      },
      { root, rootMargin: `${PRELOAD}px 0px` },
    ),
    retained: new IntersectionObserver(
      (records) => {
        for (const record of records) {
          const entry = group.entries.get(record.target);
          if (!entry) continue;
          entry.retained = record.isIntersecting;
          clearTimeout(entry.release);
          // Initial observer delivery includes every offscreen placeholder.
          // Only mounted content can need a delayed release.
          if (entry.shown && !entry.retained)
            entry.release = setTimeout(() => {
              entry.release = undefined;
              // A retained transcript loses intersections when its layout is
              // suspended. Keep the previously visible rows for the return frame.
              if (suspended()) return;
              if (!entry.retained && !entry.near) {
                entry.shown = false;
                startTransition(() => entry.visible(false));
              }
            }, 250);
        }
      },
      { root, rootMargin: `${RETAIN}px 0px` },
    ),
    size: new ResizeObserver((records) => {
      if (suspended()) return;
      for (const record of records) {
        const height =
          record.borderBoxSize[0]?.blockSize ?? record.contentRect.height;
        if (Number.isFinite(height))
          group.entries.get(record.target)?.height(height);
      }
    }),
  };
  groups.set(root, group);
  return group;
}

/** Shared observers, early preloading, a wider retention window, and cached
 * heights avoid repeated mount/parse/layout on small direction changes. */
export function observeVirtualTurn(
  element: Element,
  root: Element,
  visible: Subscriber["visible"],
  height: Subscriber["height"],
  initiallyShown: boolean,
) {
  const group = observerGroup(root);
  const entry: Subscriber = {
    shown: initiallyShown,
    near: false,
    retained: false,
    release: undefined,
    visible,
    height,
  };
  group.entries.set(element, entry);
  group.visible?.observe(element);
  group.near.observe(element);
  group.retained.observe(element);
  group.size.observe(element);
  return () => {
    clearTimeout(entry.release);
    group.pending.delete(element);
    group.entries.delete(element);
    group.visible?.unobserve(element);
    group.near.unobserve(element);
    group.retained.unobserve(element);
    group.size.unobserve(element);
    if (!group.pending.size && group.frame) {
      cancelAnimationFrame(group.frame);
      group.frame = 0;
    }
    if (!group.entries.size) {
      group.visible?.disconnect();
      group.near.disconnect();
      group.retained.disconnect();
      group.size.disconnect();
      groups.delete(root);
    }
  };
}
