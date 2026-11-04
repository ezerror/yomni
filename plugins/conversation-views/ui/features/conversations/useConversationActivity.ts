import { applicationServices } from "@anypal/plugin-sdk/application-clients";
import {
  observePluginChanges,
  affectsPluginDeclarations,
} from "@anypal/plugin-sdk/application-clients";
import { scopedPlugins } from "@anypal/plugin-sdk/application-clients";
import { createLatestRefresh } from "@anypal/ui-runtime/latest-refresh";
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
  const waitingCalls = useRef(new Map<string, Set<string>>());
  useEffect(() => {
    let alive = true;
    const restore = (
      runs: readonly import("@anypal/contracts/conversation-workflow").ConversationWorkflowRun[],
    ) => {
      if (!alive) return;
      const restored: Record<string, "running" | "waiting" | "failed"> = {};
      waitingCalls.current.clear();
      for (const run of runs) {
        if (run.status === "interrupted" || run.status === "failed")
          restored[run.sessionId] = "failed";
        else if (["starting", "running"].includes(run.status))
          restored[run.sessionId] = run.awaitingInput?.length
            ? "waiting"
            : "running";
        if (run.awaitingInput?.length)
          waitingCalls.current.set(run.sessionId, new Set(run.awaitingInput));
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
      setStates((previous) => {
        const next = { ...previous };
        if (event.type === "run.input.wait") {
          const calls =
            waitingCalls.current.get(event.sessionId) ?? new Set<string>();
          if (event.waiting) calls.add(event.toolCallId);
          else calls.delete(event.toolCallId);
          waitingCalls.current.set(event.sessionId, calls);
          next[event.sessionId] = calls.size ? "waiting" : "running";
          return next;
        }
        if (event.type === "run.completed" || event.type === "run.cancelled") {
          delete next[event.sessionId];
          waitingCalls.current.delete(event.sessionId);
        } else if (event.type === "run.failed") {
          waitingCalls.current.delete(event.sessionId);
          next[event.sessionId] = "failed";
        } else {
          if (event.type === "run.started")
            waitingCalls.current.delete(event.sessionId);
          next[event.sessionId] =
            waitingCalls.current.get(event.sessionId)?.size ||
            (event.type === "tool.started" &&
              interactions.current.has(event.call.name))
              ? "waiting"
              : "running";
        }
        return next;
      });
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
