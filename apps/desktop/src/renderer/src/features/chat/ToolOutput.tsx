import { AgentToolOutput, AgentResultProvider } from "@anypal/ui";
import type { ToolPresentation } from "@anypal/contracts";
import { ToolResultLink } from "../panels/PreviewLink";
/** The app and catalog share result layouts; the host supplies navigation. */
export function ToolOutput({
  value,
  kind,
  zh,
  name,
  input,
}: {
  value: unknown;
  kind?: ToolPresentation["kind"] | undefined;
  zh: boolean;
  name: string;
  input?: unknown;
}) {
  return (
    <AgentResultProvider link={ToolResultLink}>
      <AgentToolOutput
        name={name}
        input={input}
        value={value}
        kind={kind}
        locale={zh ? "zh" : "en"}
      />
    </AgentResultProvider>
  );
}
