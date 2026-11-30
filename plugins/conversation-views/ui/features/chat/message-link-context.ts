import { createContext } from "react";

/** The history owner grants links only for messages in its persisted record. */
export const MessageLinkContext = createContext<
  ((messageId: string) => string | undefined) | undefined
>(undefined);
