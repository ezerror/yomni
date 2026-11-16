import {
  CLIPBOARD_COMMAND_DEFINITIONS,
  CLIPBOARD_PERMISSION_DEFINITIONS,
} from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";

/** Clipboard is write-only; authorization and source cancellation stay in the dispatcher. */
export function registerClipboardCommands(
  runtime: PluginRuntime,
  writeText: (text: string) => void | Promise<void>,
): void {
  runtime.permissions.define("yomni.clipboard", CLIPBOARD_PERMISSION_DEFINITIONS);
  runtime.commands.register(
    "yomni.clipboard",
    CLIPBOARD_COMMAND_DEFINITIONS.map((definition) => ({
      ...definition,
      async run(input, execution) {
        execution.context.signal.throwIfAborted();
        await writeText((input as { text: string }).text);
      },
    })),
    new AbortController().signal,
    true,
  );
}
