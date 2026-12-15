import { webUrl } from "@yomni/plugin-sdk";
import { createHash } from "node:crypto";
import {
  isAbsolute,
  isRemotePath,
  relative,
} from "@yomni/plugin-sdk/workspace-path";
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolApprovalRequest,
} from "@yomni/contracts";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
function digest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value) ?? "null")
    .digest("hex");
}

function inside(root: string, target: unknown) {
  if (
    typeof target !== "string" ||
    !isAbsolute(root) ||
    !isAbsolute(target) ||
    isRemotePath(root) !== isRemotePath(target)
  )
    return false;
  try {
    const path = relative(root, target);
    return (
      !!path &&
      !isAbsolute(path) &&
      !path
        .split(/[\\/]/)
        .some((part) =>
          /^(?:\.\.|\.git|\.ssh|\.env(?:\..*)?|\.npmrc|\.yomni)$/i.test(part),
        )
    );
  } catch {
    return false;
  }
}

/** Only the narrow input of a verified public reader is eligible. The browser
 * process is an implementation detail, never a grant to run arbitrary commands. */
export function isPublicWebRead(call: ToolCall, tool: ToolDefinition): boolean {
  if (
    !tool.publicWebRead ||
    tool.concurrency !== "independent-read" ||
    tool.contextCategory === "mcp" ||
    call.approvalPreview != null ||
    !tool.requiredPermissions.includes("yomni.network.fetch") ||
    !tool.requiredPermissions.every((permission) =>
      [
        "yomni.network.fetch",
        "yomni.network-proxy.read",
        "yomni.process.spawn",
      ].includes(permission),
    )
  )
    return false;

  const input = record(call.input);
  if (tool.publicWebRead === "search") {
    return (
      typeof input.query === "string" &&
      !!input.query.trim() &&
      Object.keys(input).every((key) => key === "query" || key === "maxResults")
    );
  }
  if (
    tool.publicWebRead !== "page" ||
    typeof input.url !== "string" ||
    !Object.keys(input).every((key) =>
      ["url", "offset", "maxChars"].includes(key),
    )
  )
    return false;
  try {
    webUrl(input.url);
    return true;
  } catch {
    return false;
  }
}

/** Action-specific readers share a provider with mutating actions. Never infer
 * approval from tool names, presentation kinds or scheduling hints. */
export function isDeclaredRead(call: ToolCall, tool: ToolDefinition): boolean {
  // workspaceEffects controls snapshots, including for tools that only inspect a session.
  if (tool.contextCategory === "mcp" ||
      call.approvalPreview != null || tool.requiredPermissions.includes("yomni.fs.write"))
    return false;
  const rule = tool.approvalReadOnly;
  if (rule === true) return true;
  const { action } = record(call.input);
  return Array.isArray(rule) && typeof action === "string" && rule.includes(action);
}

/** The trusted provider attests to a single, prepared change, never model input. */
export function isOfficeOperation(call: ToolCall, tool: ToolDefinition, context: ToolContext) {
  const rule = tool.officeApproval, root = context.workspacePath;
  if (!rule || !root || !context.projectId || !context.sessionId || !context.runId ||
      isRemotePath(root) || !isAbsolute(root) || tool.contextCategory === "mcp") return false;
  const permissions = tool.requiredPermissions;
  if (rule !== "run-file") {
    const action = record(call.input).action;
    return call.approvalPreview == null && typeof action === "string" &&
      rule.sessionActions.includes(action) && ["add", "update"].includes(action) &&
      permissions.includes("yomni.storage.write") &&
      permissions.every(p => p === "yomni.storage.read" || p === "yomni.storage.write");
  }
  const preview = record(call.approvalPreview);
  const targets = preview.approvalTargets;
  if (preview.status !== "preview" || typeof preview.previewId !== "string" ||
      !permissions.includes("yomni.fs.write") ||
      !permissions.every(p => p === "yomni.fs.read" || p === "yomni.fs.write") ||
      !Array.isArray(targets) || targets.length !== 1 || !inside(root, targets[0]) ||
      !(preview.runFile === "create" && preview.beforeHash === null ||
        preview.runFile === "update" && typeof preview.beforeHash === "string" &&
        /^[a-f0-9]{64}$/.test(preview.beforeHash))) return false;
  const path = relative(root, targets[0]).replaceAll("\\", "/");
  if (path.split("/").some(part => !part || /^\.|[:]|[. ]$/.test(part) ||
    /^(?:node_modules|__pycache__|startup|autorun|hooks|appdata|windows)$/i.test(part))) return false;
  // Generated Python helpers are data until executed. Shell commands still require approval.
  return /\.(?:txt|md|csv|tsv|docx|xlsx|pptx|pdf)$/i.test(path) ||
    /^_build\/[\p{L}\d_ -]+\.(?:py|json)$/iu.test(path);
}

interface Boundary {
  kind: NonNullable<ToolApprovalRequest["rememberKind"]>;
  key: string;
  target?: string;
}

/** Classify prepared operations by capability. Never grant edits from a model-supplied path. */
export function approvalBoundary(
  call: ToolCall,
  context: ToolContext,
  tool?: ToolDefinition,
): Boundary {
  const permissions = tool?.requiredPermissions ?? [];
  const preview = record(call.approvalPreview);
  const args = record(call.input);
  const root = context.workspacePath;
  const targets = preview.approvalTargets;
  const exact = (): Boundary => ({
    kind: "exact",
    key: digest([root, call.input, targets]),
  });
  if (permissions.includes("yomni.fs.write")) {
    if (
      context.projectId &&
      root &&
      permissions.every(
        (p) => p === "yomni.fs.write" || p === "yomni.fs.read",
      ) &&
      Array.isArray(targets) &&
      targets.length &&
      targets.every((path) => inside(root, path))
    )
      return { kind: "workspace", key: digest(root) };
    return exact();
  }
  if (permissions.includes("yomni.browser.control")) return exact();
  if (
    tool?.presentation?.kind === "web" &&
    typeof args.url === "string" &&
    permissions.includes("yomni.network.fetch")
  ) {
    try {
      const url = new URL(args.url);
      if (
        /^https?:$/.test(url.protocol) &&
        !url.username &&
        !url.password &&
        Object.keys(args).every((k) =>
          [
            "url",
            "maxChars",
            "offset",
            "maxLength",
            "startIndex",
            "timeout",
            "format",
          ].includes(k),
        )
      )
        return { kind: "origin", key: url.origin, target: url.origin };
    } catch {
      /* Keep malformed URLs specific to this request. */
    }
    return exact();
  }
  if (permissions.includes("yomni.process.spawn")) {
    if (typeof preview.command === "string" && preview.command.trim()) {
      const { description: _description, ...execution } = args;
      return {
        kind: "command",
        key: digest([
          root,
          execution,
          preview.command,
          preview.cwd,
          preview.shell,
        ]),
      };
    }
    if (tool?.presentation?.kind !== "web") return exact();
  }
  if (
    permissions.includes("yomni.network.fetch") &&
    tool?.presentation?.kind !== "web" &&
    tool?.contextCategory !== "mcp"
  )
    return exact();
  return { kind: "tool", key: "" };
}
