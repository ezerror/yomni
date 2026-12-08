import { isAbsolute, resolve } from "@yomni/plugin-sdk/workspace-path";
import { FILE_OPEN_CAPABILITY } from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";

/** File-specific path normalization; provider selection belongs entirely to the runtime. */
export function registerFileNavigation(runtime: PluginRuntime): void {
  const signal = new AbortController().signal;
  runtime.providers.register(
    "yomni.files",
    [FILE_OPEN_CAPABILITY],
    [],
    signal,
    true,
    { promptForConsent: false },
  );
  runtime.commands.register(
    "yomni.files",
    [
      {
        id: "yomni.files.open",
        title: "Open file",
        visibility: "public",
        readOnly: false,
        requiredPermissions: [],
        inputSchema: FILE_OPEN_CAPABILITY.inputSchema,
        run: async (input, execution) => {
          let path = (input as { path: string }).path;
          if (
            path.includes("\0") ||
            /^(?:https?|javascript|data):/i.test(path) ||
            path.split(/[\\/]/).includes("..")
          )
            throw new Error("Invalid file path");
          if (!isAbsolute(path)) {
            if (!execution.context.workspacePath)
              throw new Error("File workspace unavailable");
            path = resolve(execution.context.workspacePath, path);
          }
          return (
            (await runtime.providers.execute(
              "yomni.files",
              "yomni.files.open",
              1,
              { ...(input as import("@yomni/contracts").OpenFileInput), path },
              execution.context,
              execution.request,
              [{ id: "yomni.files.open", version: 1 }],
            )) ?? { opened: false }
          );
        },
      },
    ],
    signal,
    true,
    (context) =>
      runtime.providers.isAvailable(
        "yomni.files",
        "yomni.files.open",
        1,
        context,
        { id: "files.navigation", sessionId: context.sessionId, locale: "en" },
        [{ id: "yomni.files.open", version: 1 }],
      ),
  );
}
