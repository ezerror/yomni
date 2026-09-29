import { unwrapHostResult, type DesktopApi } from "@modera/contracts";

type Conversations = DesktopApi["conversations"];

/** Preserve expected session update failures across Electron's error boundary. */
export const conversationApi = {
  update: async (...args: Parameters<Conversations["update"]>) =>
    unwrapHostResult(await window.modera.conversations.update(...args)),
  delete: async (...args: Parameters<Conversations["delete"]>) =>
    unwrapHostResult(await window.modera.conversations.delete(...args)),
};
