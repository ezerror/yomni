import { AgentToolOutput, AgentResultProvider } from "@modera/ui";
import type { ToolPresentation } from "@modera/contracts";
import { PreviewLink } from "../panels/PreviewLink";
/** The app and catalog share result layouts; the host supplies navigation. */
export function ToolOutput({
  value,
  kind,
  zh,
}: {
  value: unknown;
  kind?: ToolPresentation["kind"] | undefined;
  zh: boolean;
}) {
  return (
    <AgentResultProvider link={PreviewLink}>
      <AgentToolOutput
        name=""
        value={value}
        kind={kind}
        locale={zh ? "zh" : "en"}
      />
    </AgentResultProvider>
  );
}
