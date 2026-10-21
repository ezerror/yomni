import { isAbsolute, resolve } from "@modera/plugin-sdk/workspace-path";
import { FILE_OPEN_CAPABILITY } from "@modera/contracts";
import type { PluginRuntime } from "@modera/plugin-host";

/** File-specific path normalization; provider selection belongs entirely to the runtime. */
export function registerFileNavigation(runtime: PluginRuntime): void {
  const signal = new AbortController().signal;
  runtime.providers.register("files", [FILE_OPEN_CAPABILITY], [], signal, true);
  runtime.commands.register(
    "pal.files",
    [
      {
        id: "pal.files.open",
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
              "files",
              "files.open",
              1,
              { ...(input as import("@modera/contracts").OpenFileInput), path },
              execution.context,
              execution.request,
              [{ id: "files.open", version: 1 }],
            )) ?? { opened: false }
          );
        },
      },
    ],
    signal,
    true,
    (context) =>
      runtime.providers.isAvailable(
        "files",
        "files.open",
        1,
        context,
        { id: "files.navigation", sessionId: context.sessionId, locale: "en" },
        [{ id: "files.open", version: 1 }],
      ),
  );
}
