"use client";
import { createContext, useContext, useEffect, useId } from "react";
import type { ExecutionStyle } from "./appearance.js";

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
export function useExecutionStyle(_override?: ExecutionStyle) {
  return "standard" as const;
}

const terminalReadingKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

export function isLiveTerminalReading(event: { target: EventTarget; deltaY?: number; key?: string }) {
  if (!(event.target instanceof Element)) return false;
  if (event.key === undefined ? !event.deltaY : !terminalReadingKeys.has(event.key)) return false;
  const log = event.target.closest('[data-live-terminal-reading] [data-console-text="output"] > pre');
  return !!log && log.scrollHeight > log.clientHeight;
}
