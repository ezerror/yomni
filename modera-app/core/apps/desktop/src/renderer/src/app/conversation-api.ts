import { unwrapHostResult, type DesktopApi } from "@modera/contracts";

type Conversations = DesktopApi["conversations"];

/** Preserve expected session update failures across Electron's error boundary. */
export const conversationApi = {
  list: async (...args: Parameters<Conversations["list"]>) =>
    unwrapHostResult(await window.modera.conversations.list(...args)),
  search: async (...args: Parameters<Conversations["search"]>) =>
    unwrapHostResult(await window.modera.conversations.search(...args)),
  create: async (...args: Parameters<Conversations["create"]>) =>
    unwrapHostResult(await window.modera.conversations.create(...args)),
  get: async (...args: Parameters<Conversations["get"]>) =>
    unwrapHostResult(await window.modera.conversations.get(...args)),
  update: async (...args: Parameters<Conversations["update"]>) =>
    unwrapHostResult(await window.modera.conversations.update(...args)),
  delete: async (...args: Parameters<Conversations["delete"]>) =>
    unwrapHostResult(await window.modera.conversations.delete(...args)),
};
