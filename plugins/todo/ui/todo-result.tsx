import React from "react";
import { ToolExecution, TodoList } from "@anypal/ui";
import type { PluginToolRendererProps } from "@anypal/plugin-sdk/agent";

export default function TodoResult({
  call,
  result,
  state,
  title,
  locale,
  open,
  onOpenChange,
}: PluginToolRendererProps) {
  let output: unknown = result;
  if (result) {
    try {
      output = JSON.parse(result);
    } catch {
      /* Keep text when a tool returns non-JSON. */
    }
  }
  const tasks =
    output &&
    typeof output === "object" &&
    "todos" in output &&
    Array.isArray(output.todos)
      ? (output.todos as { id?: string; content?: string; status?: string }[])
      : undefined;
  const completed =
    tasks?.filter((item) => item.status === "completed").length ?? 0;
  const zh = locale === "zh";
  const unavailable =
    state === "running"
      ? zh
        ? "正在更新任务清单…"
        : "Updating tasks…"
      : state === "failed"
        ? zh
          ? "任务清单操作失败，请查看工具结果。"
          : "Task operation failed. Check the tool result."
        : state === "interrupted"
          ? zh
            ? "任务清单操作已中断。"
            : "Task operation interrupted."
          : zh
            ? "本次调用未返回任务清单。"
            : "No task list was returned.";
  const action =
    call.input && typeof call.input === "object" && "action" in call.input
      ? String(call.input.action)
      : "";
  return (
    <ToolExecution
      kind="tasks"
      name={call.name}
      title={title}
      target={action}
      metric={tasks ? `${completed}/${tasks.length}` : undefined}
      tone="blue"
      state={state}
      input={call.input}
      output={output}
      open={open}
      onOpenChange={onOpenChange}
      locale={locale}
    >
      {tasks && state === "done" ? (
        tasks.length ? (
          <TodoList
            title={zh ? "任务清单" : "To-dos"}
            maxHeight={152}
            items={tasks.map((item, index) => ({
              id: item.id ?? String(index),
              title: item.content,
              status:
                item.status === "inProgress"
                  ? "in-progress"
                  : (item.status as "pending" | "completed" | "cancelled"),
            }))}
          />
        ) : (
          <p>{zh ? "暂无任务" : "No tasks yet"}</p>
        )
      ) : (
        <p role="status">{unavailable}</p>
      )}
    </ToolExecution>
  );
}
