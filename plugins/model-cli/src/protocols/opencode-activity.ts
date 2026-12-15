import type { AcpActivityProvider } from "./acp-runtime";

import { OpenCodeChildren, shortMessage } from "./opencode-children";

export const openCodeActivity: AcpActivityProvider = {
  clientMeta: { "opencode/child-session-updates": true },
  open(sessionId) {
    const children = new OpenCodeChildren(sessionId);
    let burst = 0;
    let retrying = false;

    return {
      children,
      observe(method, params) {
        if (children.accepts(method)) {
          children.observe(method, params);
          return;
        }
        const { update } = params;
        if (method !== "session/update" || params.sessionId !== sessionId ||
            update?.sessionUpdate !== "session_info_update" || update._meta?.isReplay === true) return;
        const retry = update._meta?.["opencode/retry"];
        if (retry === null) {
          retrying = false;
          return;
        }
        if (!retry || typeof retry !== "object" || Array.isArray(retry)) return;
        const attempt = Number.isSafeInteger(retry.attempt) && retry.attempt > 0 ? "#" + retry.attempt : "";
        const cause = shortMessage(retry.error?.message);
        const status = Number.isInteger(retry.error?.status) && retry.error.status >= 400 &&
          retry.error.status < 600 ? "HTTP " + retry.error.status : "";
        if (!attempt && !cause && !status) return;
        if (!retrying) burst++;
        retrying = true;
        // One updatable commentary row per burst, separate from the model reply.
        return {
          type: "activity-message", kind: "commentary", id: "provider-retry:" + burst,
          order: burst, done: false,
          text: ["OpenCode ↻", attempt, status, cause].filter(Boolean).join(" · "),
        };
      },
      tool: (event, update) => children.tool(event, update),
    };
  },
};
