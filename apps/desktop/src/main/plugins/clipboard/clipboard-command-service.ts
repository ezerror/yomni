import {
  CLIPBOARD_COMMAND_DEFINITIONS,
  CLIPBOARD_PERMISSION_DEFINITIONS,
} from "@anypal/contracts";
import type { PluginRuntime } from "@anypal/plugin-host";

/** Clipboard is write-only; authorization and source cancellation stay in the dispatcher. */
export function registerClipboardCommands(
  runtime: PluginRuntime,
  writeText: (text: string) => void | Promise<void>,
): void {
  runtime.permissions.define("pal.clipboard", CLIPBOARD_PERMISSION_DEFINITIONS);
  runtime.commands.register(
    "pal.clipboard",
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
