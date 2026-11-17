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
  return (
    <div className={`yomni-reference-todo ${theme}`}>
      <Original {...props} />
    </div>
  );
}
