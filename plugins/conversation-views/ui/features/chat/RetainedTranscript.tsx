import {
  cloneElement,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type RefObject,
} from "react";
import type { MessageScroller } from "@yomni/ui/message-scroller";
import type { ToolCall } from "@yomni/contracts";
import { ToolApprovalSessionScope } from "./ToolApprovalScope";
import {
  ConversationTerminalOutputContext,
  type ConversationTerminalOutputStore,
} from "./terminal-find-output";

type Transcript = {
  element: ReactElement<ComponentProps<typeof MessageScroller>>;
  outputs: ConversationTerminalOutputStore;
  liveCalls: readonly ToolCall[];
};

export function RetainedTranscript({
  scope,
  sessionId,
  viewport,
  children,
  hasMessages,
  terminalOutputs,
  liveCalls,
}: {
  scope: string;
  sessionId?: string | undefined;
  viewport: RefObject<HTMLDivElement | null>;
  children: Transcript["element"];
  hasMessages: boolean;
  terminalOutputs: ConversationTerminalOutputStore;
  liveCalls: readonly ToolCall[];
}) {
  const host = useRef<HTMLDivElement>(null);
  const recent = useRef<{ scope: string; views: ReadonlyMap<string, Transcript> } | undefined>(undefined);
  const shown = useRef<{ scope: string; sessionId: string; ids: ReadonlySet<string> } | undefined>(undefined);
  const [ready, setReady] = useState<{ scope: string; sessionId: string }>();
  const entries = recent.current?.scope === scope ? recent.current.views : undefined;
  const views = new Map(entries);
  if (sessionId) {
    views.delete(sessionId);
    views.set(sessionId, { element: children, outputs: terminalOutputs, liveCalls });
    if (views.size > 2) views.delete(views.keys().next().value!);
  }
  const previous = shown.current?.scope === scope ? shown.current : undefined;
  const waiting = !!sessionId && !!previous && previous.sessionId !== sessionId &&
    views.has(previous.sessionId) && !previous.ids.has(sessionId) &&
    !(ready?.scope === scope && ready.sessionId === sessionId);
  const presented = waiting ? previous.sessionId : sessionId;

  useLayoutEffect(() => {
    recent.current = sessionId ? { scope, views } : undefined;
    shown.current = presented
      ? { scope, sessionId: presented, ids: new Set([...views.keys()].filter(id => id === presented || previous?.ids.has(id))) }
      : undefined;
    if (!sessionId) return;
    const node = host.current?.querySelector<HTMLDivElement>(
      '.conversation-transcript-view[data-selected="true"] .messages',
    ) ?? null;
    viewport.current = node;
    return () => {
      if (viewport.current === node) viewport.current = null;
    };
  });
  useLayoutEffect(() => {
    if (!waiting || !sessionId) return;
    const target = viewport.current;
    if (!target) return;
    let frame = 0;
    let previousPosition: string | undefined;
    const deadline = performance.now() + 2000;
    const prepare = () => {
      const viewportBounds = target.getBoundingClientRect();
      const blank = [...target.querySelectorAll('.virtual-turn-body[data-rendered="false"]')]
        .some(element => {
          const bounds = element.getBoundingClientRect();
          return Math.min(bounds.bottom, viewportBounds.bottom) -
            Math.max(bounds.top, viewportBounds.top) > 2;
        });
      const position = `${target.scrollTop}:${target.scrollHeight}`;
      const rendered = !hasMessages || !!target.querySelector("[data-message-id]");
      if ((rendered && !blank && position === previousPosition) || performance.now() >= deadline) {
        setReady({ scope, sessionId });
        return;
      }
      previousPosition = rendered && !blank ? position : undefined;
      frame = requestAnimationFrame(prepare);
    };
    frame = requestAnimationFrame(prepare);
    return () => cancelAnimationFrame(frame);
  }, [waiting, scope, sessionId, viewport, hasMessages]);

  if (!sessionId) return children;
  return (
    <div className="conversation-transcript-stack" ref={host}>
      {[...views.keys()].sort().map((id) => {
        const active = id === sessionId;
        const view = views.get(id)!;
        return (
          <div
            key={JSON.stringify([scope, id])}
            className="conversation-transcript-view"
            data-selected={active}
            data-presented={id === presented}
            inert={!active && waiting ? true : undefined}
          >
            <ConversationTerminalOutputContext.Provider value={view.outputs}>
              <ToolApprovalSessionScope sessionId={id} liveCalls={view.liveCalls}>
                {cloneElement(view.element, {
                  viewportRef: undefined,
                  onFollowChange: active ? view.element.props.onFollowChange : undefined,
                })}
              </ToolApprovalSessionScope>
            </ConversationTerminalOutputContext.Provider>
          </div>
        );
      })}
    </div>
  );
}
