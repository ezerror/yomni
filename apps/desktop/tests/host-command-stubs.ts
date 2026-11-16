import {
  FILE_COMMAND_DEFINITIONS,
  PROCESS_COMMAND_DEFINITIONS,
  CLIPBOARD_COMMAND_DEFINITIONS,
  type PluginCommandDeclaration,
} from "@yomni/contracts";
import type { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";

/** Complete host metadata for activation tests; existing real services always win. */
export function registerHostCommandStubs(
  commands: CommandRegistry,
  signal: AbortSignal,
): void {
  const definitions: PluginCommandDeclaration[] = [
    ...FILE_COMMAND_DEFINITIONS,
    ...PROCESS_COMMAND_DEFINITIONS,
    ...CLIPBOARD_COMMAND_DEFINITIONS,
    ...[
      "yomni.files.open",
      "yomni.host.browser.open",
      "yomni.files.add-to-chat",
      "yomni.files.save-as",
    ].map((id) => ({
      id,
      title: id,
      visibility: "public" as const,
      requiredPermissions: [],
      inputSchema: { type: "object" },
    })),
  ];
  for (const definition of definitions) {
    const owner = definition.id.split(".").slice(0, 2).join(".");
    try {
      commands.bound(owner, definition.id);
      continue;
    } catch {
      /* Not registered. */
    }
    commands.register(
      owner,
      [{ ...definition, run: async () => undefined }],
      signal,
      true,
    );
  }
}
