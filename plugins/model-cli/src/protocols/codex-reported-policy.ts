import type { DiagnosticEvent } from "@yomni/contracts";

type Receipt = {
  sandbox?: unknown;
  approvalPolicy?: unknown;
  approval_policy?: unknown;
  approvalsReviewer?: unknown;
  approvals_reviewer?: unknown;
};

function field(primary: unknown, alternate: unknown) {
  if (primary != null && alternate != null && primary !== alternate) return;
  return primary ?? alternate;
}

function policy(reply: Receipt) {
  const box = reply.sandbox;
  const kind = box && typeof box === "object" && "type" in box ? box.type : box;
  const approval = field(reply.approvalPolicy, reply.approval_policy);
  const reviewer = field(reply.approvalsReviewer, reply.approvals_reviewer);
  return {
    approval: approval === "never" || approval === "on-request" ||
      approval === "on-failure" || approval === "untrusted" ? approval : undefined,
    reviewer: reviewer === "auto_review" ? "auto-review" : reviewer === "user" ? "user" : undefined,
    sandbox: kind === "readOnly" || kind === "read-only" ? "read-only"
      : kind === "workspaceWrite" || kind === "workspace-write" ? "workspace-write"
      : kind === "dangerFullAccess" || kind === "danger-full-access" ? "danger-full-access"
      : undefined,
  };
}

/** Diagnostic names for complete native policies only. Never apply these as
 * composer settings: requesting approval can still permit workspace edits. */
export function reportedCodexPermissionMode(reply: Receipt) {
  const { approval, reviewer, sandbox } = policy(reply);
  if (!approval || !reviewer || !sandbox) return null;
  if (sandbox === "read-only")
    return approval === "on-request" && reviewer === "user" ? "ask" : "read-only";
  if (sandbox === "workspace-write" && approval === "on-request" && reviewer === "auto-review")
    return "auto";
  if (sandbox === "danger-full-access" && approval === "never" && reviewer === "user")
    return "full-access";
  return null;
}

/** Compare only fields the CLI explicitly reported. Paths, extra config and
 * arbitrary provider values must never be copied into an operation name. */
export function codexPolicyDifferences(
  phase: "start" | "resume",
  request: Receipt,
  reply: Receipt,
): DiagnosticEvent[] {
  const wanted = policy(request);
  const received = policy(reply);
  const mode = reportedCodexPermissionMode(reply);
  const prefix = "cli.codex.policy." + phase + (mode ? "." + mode : "");
  const result: DiagnosticEvent[] = [];
  for (const key of ["approval", "reviewer", "sandbox"] as const) {
    const from = wanted[key];
    const to = received[key];
    if (from && to && from !== to)
      result.push({ operation: [prefix, key, from, to].join("."), level: "warn", code: "CONFLICT" });
  }
  return result;
}
