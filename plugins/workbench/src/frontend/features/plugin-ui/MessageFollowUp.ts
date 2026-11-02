import { createContext } from "react";

/** A message surface may request a turn in its currently bound conversation. */
export const MessageFollowUp = createContext<
  ((prompt: string) => Promise<void>) | undefined
>(undefined);
