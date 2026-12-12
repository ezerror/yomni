import { useId } from "react";
import { Button } from "@yomni/ui";
import type {
  OrchestrationTask,
  OrchestrationDispatch,
} from "../../shared/orchestration";
import { taskStatus, type Translate } from "./components";

/** Store dependency IDs refer to tasks already created in the same run. */
export function TaskGraph({
  tasks,
  dispatches,
  select,
  t,
}: {
  tasks: OrchestrationTask[];
  dispatches: OrchestrationDispatch[];
  select(id: string): void;
  t: Translate;
}) {
  const marker = useId().replace(/:/g, "");
  const levels = new Map<string, number>();
  const rows: number[] = [];
  const points = new Map<string, { x: number; y: number }>();
  for (const task of tasks) {
    const depth = task.deps.reduce(
      (n, id) => Math.max(n, (levels.get(id) ?? -1) + 1),
      0,
    );
    const row = rows[depth] ?? 0;
    rows[depth] = row + 1;
    levels.set(task.id, depth);
    points.set(task.id, { x: 8 + depth * 166, y: 8 + row * 62 });
  }
  return (
    <div
      className="orch-graph-scroll"
      role="region"
      aria-label={t("Task dependencies", "任务依赖图")}
      tabIndex={0}
    >
      <div
        className="orch-graph"
        style={{
          width: Math.max(1, rows.length) * 166,
          height: Math.max(1, ...rows) * 62,
        }}
      >
        <svg aria-hidden="true" width="100%" height="100%">
          <defs>
            <marker
              id={marker}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
            </marker>
          </defs>
          {tasks.flatMap((task) =>
            task.deps.map((id) => {
              const from = points.get(id),
                to = points.get(task.id);
              if (!from || !to) return null;
              const x = from.x + 136,
                y = from.y + 22,
                end = to.y + 22,
                mid = (x + to.x) / 2;
              return (
                <path
                  key={id + task.id}
                  d={`M${x} ${y} C${mid} ${y},${mid} ${end},${to.x - 2} ${end}`}
                  fill="none"
                  stroke="currentColor"
                  markerEnd={`url(#${marker})`}
                />
              );
            }),
          )}
        </svg>
        {tasks.map((task) => {
          const point = points.get(task.id)!;
          return (
            <div
              className="orch-node-position"
              key={task.id}
              style={{ left: point.x, top: point.y }}
            >
              <Button
                variant="outline"
                className="orch-node"
                onClick={() => select(task.id)}
              >
                <strong>{task.title}</strong>
                <small>
                  {taskStatus(
                    task,
                    t,
                    dispatches.find((d) => d.id === task.currentDispatchId),
                  )}
                </small>
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
