import { createContext } from "react";

type DisclosureLevel = "turn" | "group" | "tool" | "reasoning";
interface DisclosureChoices {
  get(level: DisclosureLevel, id: string): boolean | undefined;
  set(level: DisclosureLevel, id: string, open: boolean): void;
}

const storagePrefix = "yomni.conversation-disclosure:";
const conversations = new Map<string, DisclosureChoices>();

export const ConversationDisclosureContext = createContext<DisclosureChoices | undefined>(undefined);

/** Remember deliberate disclosure choices by conversation and stable activity ID. */
export function conversationDisclosure(scope: string | undefined) {
  if (!scope) return undefined;
  const cached = conversations.get(scope);
  if (cached) return cached;

  const key = storagePrefix + scope;
  const values = new Map<string, boolean>();
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (saved && typeof saved === "object") {
      for (const [id, open] of Object.entries(saved)) {
        if (typeof open === "boolean") values.set(id, open);
      }
    }
  } catch {
    // The current window can still remember choices without local storage.
  }

  const choices: DisclosureChoices = {
    get: (level, id) => values.get(`${level}:${id}`),
    set: (level, id, open) => {
      const entry = `${level}:${id}`;
      if (values.get(entry) === open) return;
      values.set(entry, open);
      try {
        window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(values)));
      } catch {
        // Keep the in-memory choice available.
      }
    },
  };
  conversations.set(scope, choices);
  return choices;
}
