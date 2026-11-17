import { useEffect, useRef, useState, type ReactNode } from "react";
import { observeVirtualTurn } from "./virtual-turn-observer";
import "./virtual-turn.css";
/** Shared observers per viewport. User messages remain available to navigation. */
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
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const pinnedRef = useRef(pinned || interacted);
  pinnedRef.current = pinned || interacted;
  useEffect(() => {
    const element = node.current;
    const root = element?.closest(
      '.yomni-agent-activity-viewport[data-overflow="scroll"], .yomni-message-scroller-viewport, .conversation-stage-reading',
    );
    if (!element || !root || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    return observeVirtualTurn(
      element,
      root,
      (value) => {
        if (!value && pinnedRef.current) return;
        setVisible(value);
      },
      (value) => {
        if (renderedRef.current) height.current = value;
      },
      renderedRef.current,
    );
  }, [pinned]);
  return (
    <div
      ref={node}
      className="virtual-turn-body"
      data-rendered={rendered}
      style={rendered ? undefined : { height: height.current }}
      onPointerDownCapture={() => setInteracted(true)}
      onFocusCapture={() => setInteracted(true)}
    >
      {rendered ? children : null}
    </div>
  );
}
