import { AsyncLocalStorage } from "node:async_hooks";
import type { BrowserWindow } from "electron";
import {
  isAbsolute,
  isRemotePath,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import {
  FILE_OPEN_CAPABILITY,
  type OpenFileInput,
  type PluginCommandExecution,
} from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";
import {
  sameFileExecutionHost,
  type WorkspaceFileDestination,
} from "./workspace-file-navigation";

type NavigateFile = (
  path: string,
  execution: PluginCommandExecution,
) => Promise<
  (WorkspaceFileDestination & { window: BrowserWindow }) | undefined
>;
const activeFileDestination = new AsyncLocalStorage<
  WorkspaceFileDestination & { window: BrowserWindow; active: boolean }
>();

export function fileNavigationWindow(
  sessionId: string,
  projectId?: string,
): BrowserWindow | undefined {
  const destination = activeFileDestination.getStore();
  if (
    destination?.active &&
    destination?.sessionId === sessionId &&
    destination.projectId === projectId
  )
    return destination.window;
}

/** File-specific path normalization; provider selection belongs entirely to the runtime. */
export function registerFileNavigation(
  runtime: PluginRuntime,
  navigate?: NavigateFile,
): void {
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
          const { preferOwningWorktree, ...location } = input as OpenFileInput;
          let { path } = location;
          if (
            path.includes("\0") ||
            /^(?:https?|javascript|data):/i.test(path) ||
            path.split(/[\\/]/).includes("..")
          )
            throw new Error("Invalid file path");
          const workspace = execution.context.workspacePath;
          if (
            !isAbsolute(path) ||
            (preferOwningWorktree &&
              isRemotePath(workspace) &&
              path.startsWith("/"))
          ) {
            if (!workspace) throw new Error("File workspace unavailable");
            path = resolve(workspace, path);
          }
          const open = async (
            context: PluginCommandExecution["context"],
            request: PluginCommandExecution["request"],
            path: string,
          ) =>
            (await runtime.providers.execute(
              "yomni.files",
              "yomni.files.open",
              1,
              { ...location, path },
              context,
              request,
              [{ id: "yomni.files.open", version: 1 }],
            )) ?? { opened: false };
          if (
            preferOwningWorktree &&
            workspace &&
            !sameFileExecutionHost(workspace, path)
          )
            return { opened: false };
          const destination = preferOwningWorktree
            ? await navigate?.(path, execution)
            : undefined;
          if (!destination)
            return open(execution.context, execution.request, path);
          const { projectId, sessionId, workspacePath } = destination;
          const context = {
            ...execution.context,
            projectId,
            sessionId,
            workspacePath,
          };
          const request = {
            id: "yomni.files.navigation",
            projectId,
            sessionId,
            locale: execution.request.locale,
          };
          execution.context.signal.throwIfAborted();
          const navigation = { ...destination, active: true };
          try {
            return await activeFileDestination.run(navigation, () =>
              runtime.commands.withRetargetedContext(
                execution.context,
                context,
                () => open(context, request, destination.path),
              ),
            );
          } finally {
            navigation.active = false;
          }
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
