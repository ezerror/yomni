import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { isToolSetupRequiredResult } from "@yomni/contracts/tool-provider";
import { parsedResult } from "./toolPresentation";

export interface ToolSetupSettingsTarget {
  readonly owner: string;
  readonly page: string;
}

export const toolSettingsPage = {
  slot: "yomni.app-conversations.settings",
  contributionId: "yomni.settings.page",
};

export function toolSetupSettingsTarget(
  call: ToolCall,
  message?: ChatMessage,
): ToolSetupSettingsTarget | undefined {
  const provenance = message?.toolProvenance;
  if (
    message?.role !== "tool" ||
    message.toolCallId !== call.id ||
    provenance?.tool !== call.name ||
    !provenance.owner
  ) {
    return undefined;
  }
  const result = parsedResult(message);
  return isToolSetupRequiredResult(result)
    ? { owner: provenance.owner, page: result.toolSetup.page }
    : undefined;
}
