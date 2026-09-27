"use client";
import { createContext, useContext, useEffect, useId } from "react";
import type { ExecutionStyle } from "./appearance.js";
import { useUi } from "./provider.js";

export const ExecutionStyleContext = createContext<ExecutionStyle | undefined>(undefined);
export const ActivityInteractionContext = createContext<((id: string, waiting: boolean) => void) | null>(null);
export function useActivityInteraction(waiting: boolean) {
  const register = useContext(ActivityInteractionContext);
  const id = useId();
  useEffect(() => {
    register?.(id, waiting);
    return () => register?.(id, false);
  }, [id, register, waiting]);
}
export function useExecutionStyle(override?: ExecutionStyle) {
  const inherited = useContext(ExecutionStyleContext);
  const { appearance } = useUi();
  return override ?? inherited ?? appearance.execution;
}
