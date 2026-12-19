import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranscriptReveal } from "./transcript-reveal";
import { observeVirtualTurn } from "./virtual-turn-observer";
import "./virtual-turn.css";
/** Keep a lightweight navigation anchor when the turn is outside the viewport. */
export function VirtualTurn({
  children,
  placeholder,
  pinned,
  initialVisible,
  estimate = 160,
  toolCallId,
}: {
  children: ReactNode;
  placeholder?: ReactNode;
  pinned: boolean;
  initialVisible: boolean;
  estimate?: number;
  toolCallId?: string;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(initialVisible);
  const [interacted, setInteracted] = useState(false);
  const height = useRef(estimate);
  const rendered = pinned || visible || interacted;
  useTranscriptReveal(rendered);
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
        if (!value && renderedRef.current) height.current = element.getBoundingClientRect().height;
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
      data-tool-call-id={toolCallId}
      style={rendered ? undefined : { height: height.current }}
      onPointerDownCapture={() => setInteracted(true)}
      onFocusCapture={() => setInteracted(true)}
    >
      {rendered ? children : placeholder}
    </div>
  );
}
