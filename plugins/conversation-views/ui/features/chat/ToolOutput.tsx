import { AgentToolOutput } from "@yomni/ui/agent-tool-results";
import { AgentResultProvider } from "@yomni/ui/agent-result-link";
import type { ToolPresentation } from "@yomni/contracts";
import { ToolResultLink } from "@yomni/ui-runtime";
/** The app and catalog share result layouts; the host supplies navigation. */
export function ToolOutput({
  value,
  kind,
  zh,
  name,
  input,
  followOutput = false,
}: {
  value: unknown;
  kind?: ToolPresentation["kind"] | undefined;
  zh: boolean;
  name: string;
  input?: unknown;
  followOutput?: boolean;
}) {
  return (
    <AgentResultProvider link={ToolResultLink}>
      <AgentToolOutput
        name={name}
        input={input}
        value={value}
        kind={kind}
        locale={zh ? "zh" : "en"}
        followOutput={followOutput}
      />
    </AgentResultProvider>
  );
}
