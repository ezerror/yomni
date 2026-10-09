import { useEffect, useRef, useState, type ReactNode } from "react";

type ObserverGroup = {
  observer: IntersectionObserver;
  callbacks: Map<Element, (visible: boolean) => void>;
};
const groups = new WeakMap<Element, ObserverGroup>();
/** One observer per viewport. User messages remain available to navigation. */
export function VirtualTurn({
  children,
  pinned,
  initialVisible,
  estimate = 160,
}: {
  children: ReactNode;
  pinned: boolean;
  initialVisible: boolean;
  estimate?: number;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(initialVisible);
  const [interacted, setInteracted] = useState(false);
  const height = useRef(estimate);
  const rendered = pinned || visible || interacted;
  useEffect(() => {
    const element = node.current;
    const root = element?.closest(
      ".mu-message-scroller-viewport, .conversation-stage-reading",
    );
    if (!element || !root || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    let group = groups.get(root);
    if (!group) {
      const callbacks = new Map<Element, (visible: boolean) => void>();
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries)
            callbacks.get(entry.target)?.(entry.isIntersecting);
        },
        { root, rootMargin: "800px 0px" },
      );
      group = { observer, callbacks };
      groups.set(root, group);
    }
    group.callbacks.set(element, setVisible);
    group.observer.observe(element);
    return () => {
      group!.observer.unobserve(element);
      group!.callbacks.delete(element);
      if (!group!.callbacks.size) {
        group!.observer.disconnect();
        groups.delete(root);
      }
    };
  }, []);
  useEffect(() => {
    const element = node.current;
    if (!element || !rendered) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry)
        height.current =
          entry.borderBoxSize[0]?.blockSize ?? element.offsetHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [rendered]);
  return (
    <div
      ref={node}
      className="virtual-turn-body"
      style={rendered ? undefined : { height: height.current }}
      onPointerDownCapture={() => setInteracted(true)}
      onFocusCapture={() => setInteracted(true)}
    >
      {rendered ? children : null}
    </div>
  );
}
