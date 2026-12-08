import type { ApprovalMode } from "@yomni/contracts";

export type CodexApproval = "on-request" | "never";
export type CodexWindowsSandbox = "unelevated";

export function codexApproval(mode: ApprovalMode | "own", guard?: "ask" | "allow"): CodexApproval {
  return (guard ? guard === "allow" : mode === "full") ? "never" : "on-request";
}

export const codexSandbox = "workspace-write";

export function codexPermissionConfig(
  approval: CodexApproval,
  windowsSandbox?: CodexWindowsSandbox,
  platform = process.platform,
) {
  return [
    "-c", `sandbox_mode="${codexSandbox}"`,
    "-c", `approval_policy="${approval}"`,
    "-c", 'approvals_reviewer="user"',
    ...(platform === "win32" ? ["-c", `features.prefer_mxc=${windowsSandbox === undefined}`] : []),
    ...(windowsSandbox ? ["-c", `windows.sandbox="${windowsSandbox}"`] : []),
  ];
}

const managedValueFlags = new Set(["--sandbox", "-s", "--ask-for-approval", "-a", "--permission-profile"]);
const managedFlags = new Set(["--disable-sandbox", "--dangerously-bypass-approvals-and-sandbox", "--yolo", "--full-auto"]);

function changesPermissions(override: string | undefined) {
  const key = override?.split("=", 1)[0]?.replaceAll(/["'\s]/g, "");
  return key === "features.prefer_mxc" || Boolean(key &&
    /^(?:sandbox_mode|approval_policy|approvals_reviewer|default_permissions|permissions|windows)(?:\.|$)/.test(key));
}

export function codexTerminalArgs(
  args: readonly string[],
  approval: CodexApproval,
  windowsSandbox?: CodexWindowsSandbox,
) {
  const clean = withoutCodexPermissionOverrides(args);
  const end = clean.indexOf("--");
  clean.splice(end < 0 ? clean.length : end, 0, ...codexPermissionConfig(approval, windowsSandbox));
  return clean;
}

export function withoutCodexPermissionOverrides(args: readonly string[]) {
  const result = [];
  for (let i = 0; i < args.length; ++i) {
    const arg = args[i]!;
    if (arg === "--") return [...result, ...args.slice(i)];
    const flag = arg.split("=", 1)[0]!;
    if (managedFlags.has(flag)) continue;
    if (managedValueFlags.has(flag)) {
      if (arg === flag && args[i + 1] !== "--") i++;
      continue;
    }
    if (/^-[sa][^-]/.test(arg)) continue;
    if (arg === "--config" || arg === "-c") {
      if (changesPermissions(args[i + 1])) {
        i++;
        continue;
      }
    } else if ((arg.startsWith("--config=") && changesPermissions(arg.slice(9))) ||
        (arg.startsWith("-c") && changesPermissions(arg.slice(2).replace(/^=/, "")))) {
      continue;
    }
    result.push(arg);
  }
  return result;
}
