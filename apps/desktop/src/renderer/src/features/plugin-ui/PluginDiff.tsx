import { AgentDiffResult } from "@pal/ui";
import type { PluginUiNode } from "@pal/contracts";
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
