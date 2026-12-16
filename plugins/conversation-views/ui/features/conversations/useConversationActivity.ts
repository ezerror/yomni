import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import {
  observePluginChanges,
  affectsPluginDeclarations,
} from "@yomni/plugin-sdk/application-clients";
import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import { createLatestRefresh } from "@yomni/ui-runtime/latest-refresh";
import { subscribeRuns } from "../chat/run-subscription";
import { runApi } from "../../app/run-api";
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
type Activity = Record<string, "running" | "waiting" | "failed" | "approval">;
const ActivityContext = createContext<Activity>({});
export function ConversationActivityProvider({
  children,
}: {
  children: ReactNode;
}) {
  const activity = useActivitySource();
  return createElement(ActivityContext.Provider, { value: activity }, children);
}
export function useConversationActivity() {
  return useContext(ActivityContext);
}
function useActivitySource() {
  const [states, setStates] = useState<
    Record<string, "running" | "waiting" | "failed">
  >({});
  const interactions = useRef(new Set<string>());
  useEffect(() => {
    let alive = true;
    // Scope questions to their owning turn. A concurrent tool completion
    // cannot close another call's question or clear a newer turn's status.
    const active = new Map<string, { runId: string; calls: Set<string>; sequence: number }>();
    const restore = (
      runs: readonly import("@yomni/contracts/conversation-workflow").ConversationWorkflowRun[],
    ) => {
      if (!alive) return;
      const restored: Record<string, "running" | "waiting" | "failed"> = {};
      active.clear();
      for (const run of runs) {
        if (run.status === "interrupted" || run.status === "failed")
          restored[run.sessionId] = "failed";
        else if (["starting", "running"].includes(run.status)) {
          const calls = new Set(run.awaitingInput);
          active.set(run.sessionId, { runId: run.runId, calls, sequence: run.eventSequence ?? 0 });
          restored[run.sessionId] = calls.size ? "waiting" : "running";
        }
      }
      setStates(restored);
    };
    const definitions = createLatestRefresh(async (isCurrent) => {
      const projects = await applicationServices().projects.list();
      const snapshot = await scopedPlugins(projects.activeId).list();
      if (alive && isCurrent())
        interactions.current = new Set(
          snapshot.plugins.flatMap((p) =>
            p.toolDefinitions
              .filter((t) => t.executionKind === "interaction")
              .map((t) => t.id),
          ),
        );
    });
    void definitions.refresh().catch(() => {});
    const offPlugins = observePluginChanges((e) => {
      if (!e.sessionId && affectsPluginDeclarations(e))
        void definitions.refresh().catch(() => {});
    });
    const off = subscribeRuns(runApi, restore, (event) => {
      if (
        ![
          "run.started",
          "run.completed",
          "run.failed",
          "run.cancelled",
          "tool.started",
          "tool.finished",
          "run.input.wait",
        ].includes(event.type)
      )
        return;
      const { sessionId, runId } = event;
      let current = active.get(sessionId);
      if (event.eventSequence !== undefined && current && event.eventSequence <= current.sequence) return;
      if (event.type === "run.started") {
        if (current?.runId !== runId) {
          current = { runId, calls: new Set(), sequence: 0 };
          active.set(sessionId, current);
        }
      } else if (current && current.runId !== runId) return;
      if (event.type === "run.completed" || event.type === "run.cancelled" || event.type === "run.failed") {
        active.delete(sessionId);
        setStates(previous => {
          if (event.type === "run.failed") return { ...previous, [sessionId]: "failed" };
          if (!previous[sessionId]) return previous;
          const next = { ...previous };
          delete next[sessionId];
          return next;
        });
        return;
      }
      if (!current) return;
      current.sequence = event.eventSequence ?? current.sequence;
      const { calls } = current;
      if (event.type === "run.input.wait") {
        if (event.waiting) calls.add(event.toolCallId);
        else calls.delete(event.toolCallId);
      } else if (event.type === "tool.started" && interactions.current.has(event.call.name)) {
        calls.add(event.call.id);
      } else if (event.type === "tool.finished" && event.message.toolCallId) {
        calls.delete(event.message.toolCallId);
      }
      const status = calls.size ? "waiting" : "running";
      setStates(previous => previous[sessionId] === status ? previous : { ...previous, [sessionId]: status });
    });
    return () => {
      alive = false;
      definitions.dispose();
      off();
      offPlugins();
    };
  }, []);
  const [approvals, setApprovals] = useState<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const requests = await applicationServices()
          .tools.approvals()
          .then((snapshot) => snapshot.pending);
        if (alive)
          setApprovals((previous) => {
            const next = new Set(requests.map((r) => String(r.sessionId)));
            return next.size === previous.size &&
              [...next].every((id) => previous.has(id))
              ? previous
              : next;
          });
      } finally {
        if (alive) timer = setTimeout(() => void poll().catch(() => {}), 1000);
      }
    };
    void poll().catch(() => {});
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  return {
    ...states,
    ...Object.fromEntries(
      [...approvals].map((id) => [id, "approval" as const]),
    ),
  };
}
