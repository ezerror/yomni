import { AgentDiffResult } from "@anypal/ui/agent-tool-results";
import type { PluginUiNode } from "@anypal/contracts";
export function PluginDiff({
  node,
}: {
  node: Extract<PluginUiNode, { type: "diff" }>;
}) {
  return (
    <AgentDiffResult
      before={node.before}
      after={node.after}
      {...(node.startLine === undefined ? {} : { startLine: node.startLine })}
      {...(node.truncated === undefined ? {} : { truncated: node.truncated })}
    />
  );
}
