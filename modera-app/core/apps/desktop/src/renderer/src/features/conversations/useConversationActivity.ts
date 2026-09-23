import { subscribeRuns } from "../chat/run-subscription";
import { useEffect, useRef, useState } from "react";
export function useConversationActivity() {
  const [states, setStates] = useState<
    Record<string, "running" | "waiting" | "failed" | "paused">
  >({});
  const interactions = useRef(new Set<string>());
  useEffect(() => {
    let alive = true;
    const restore = (
      runs: readonly import("@modera/contracts").RunSnapshot[],
    ) => {
      if (!alive) return;
      const restored: Record<
        string,
        "running" | "waiting" | "failed" | "paused"
      > = {};
      for (const run of runs) {
        if (run.status === "interrupted" || run.status === "failed")
          restored[run.sessionId] = "failed";
        else if (run.status === "paused") restored[run.sessionId] = "paused";
        else if (
          ["starting", "running", "pause-requested"].includes(run.status)
        )
          restored[run.sessionId] = "running";
      }
      setStates(restored);
    };
    async function definitions() {
      const projects = await window.modera.projects.list();
      const snapshot = await window.modera.plugins.list(projects.activeId);
      if (alive)
        interactions.current = new Set(
          snapshot.plugins.flatMap((p) =>
            p.toolDefinitions
              .filter((t) => t.executionKind === "interaction")
              .map((t) => t.id),
          ),
        );
    }
    void definitions().catch(() => {});
    const offPlugins = window.modera.plugins.onUiChanged((e) => {
      if (!e.sessionId) void definitions().catch(() => {});
    });
    const off = subscribeRuns(window.modera.runs, restore, (event) => {
      if (
        ![
          "run.started",
          "run.pause",
          "run.completed",
          "run.failed",
          "run.cancelled",
          "tool.started",
          "tool.finished",
        ].includes(event.type)
      )
        return;
      setStates((previous) => {
        const next = { ...previous };
        if (event.type === "run.completed" || event.type === "run.cancelled")
          delete next[event.sessionId];
        else if (event.type === "run.failed") next[event.sessionId] = "failed";
        else if (event.type === "run.pause") {
          if (event.state === "paused") next[event.sessionId] = "paused";
          else if (event.state === "running") next[event.sessionId] = "running";
        } else
          next[event.sessionId] =
            event.type === "tool.started" &&
            interactions.current.has(event.call.name)
              ? "waiting"
              : "running";
        return next;
      });
    });
    return () => {
      alive = false;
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
        const requests = await window.modera.approvals.list();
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
    ...Object.fromEntries([...approvals].map((id) => [id, "waiting" as const])),
  };
}
