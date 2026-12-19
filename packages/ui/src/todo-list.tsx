"use client";
import { useReferenceTheme } from "./reference-theme.js";
import {
  TodoList as Original,
  type TodoListProps,
} from "./reference/todo/components/agents/todo-list.js";
export type {
  TodoItem,
  TodoItemStatus,
  TodoListProps,
} from "./reference/todo/components/agents/todo-list.js";

/** Original reference component; the outer scope isolates its original theme. */
export function TodoList(props: TodoListProps) {
  const theme = useReferenceTheme();
  // Match the completed-list effect on the initial frame. Explicit open
  // preferences and later completion changes still belong to the original.
  const defaultOpen = props.defaultOpen ?? (
    props.collapseOnComplete === false ||
    props.items.length === 0 ||
    props.items.some((item) => item.status !== "completed")
  );
  return (
    <div className={`yomni-reference-todo ${theme}`}>
      <Original {...props} defaultOpen={defaultOpen} />
    </div>
  );
}
