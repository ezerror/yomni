import { createContext, useContext, useSyncExternalStore } from "react";

const emptyOutput: ReadonlyMap<string, string> = new Map();
const getEmptyOutput = () => emptyOutput;
const subscribeToEmptyOutput = () => () => {};

export class ConversationTerminalOutputStore {
  private output = emptyOutput;
  private listeners = new Set<() => void>();

  getSnapshot = () => this.output;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  set(callId: string, output: string | undefined) {
    if (this.output.get(callId) === output) return;
    const next = new Map(this.output);
    if (output === undefined) next.delete(callId);
    else next.set(callId, output);
    this.output = next;
    for (const listener of this.listeners) listener();
  }
}

export const ConversationTerminalOutputContext = createContext<ConversationTerminalOutputStore | undefined>(undefined);

export function useConversationTerminalOutput() {
  const store = useContext(ConversationTerminalOutputContext);
  return useSyncExternalStore(store?.subscribe ?? subscribeToEmptyOutput, store?.getSnapshot ?? getEmptyOutput);
}
