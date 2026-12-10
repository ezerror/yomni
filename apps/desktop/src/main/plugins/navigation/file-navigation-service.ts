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
import { findNativeWindow } from "../../platform/native-window-context";
import {
  sameFileExecutionHost,
  type WorkspaceFileTarget,
} from "./workspace-file-navigation";

type NavigateFile = (
  path: string,
  execution: PluginCommandExecution,
) => Promise<(WorkspaceFileTarget & { window: BrowserWindow }) | undefined>;
interface FilePanelNavigation {
  window: BrowserWindow;
  projectId: string | undefined;
  sessionId: string;
  switchConversation: boolean;
  active: boolean;
}
const activeFileNavigation = new AsyncLocalStorage<FilePanelNavigation>();

export function filePanelNavigation(
  sessionId: string,
  projectId?: string,
): Pick<FilePanelNavigation, "window" | "switchConversation"> | undefined {
  const navigation = activeFileNavigation.getStore();
  if (
    navigation?.active &&
    navigation.sessionId === sessionId &&
    navigation.projectId === projectId
  )
    return navigation;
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
          const sourceWindow = preferOwningWorktree
            ? findNativeWindow()
            : undefined;
          const target = preferOwningWorktree
            ? await navigate?.(path, execution)
            : undefined;
          const targetPath = target?.path ?? path;
          const destination =
            target?.sessionId !== undefined ? target : undefined;
          const window = target?.window ?? sourceWindow;
          if (!window)
            return open(execution.context, execution.request, targetPath);
          const context = destination
            ? {
                ...execution.context,
                projectId: destination.projectId,
                sessionId: destination.sessionId,
                workspacePath: destination.workspacePath,
              }
            : execution.context;
          context.signal.throwIfAborted();
          const navigation: FilePanelNavigation = {
            window,
            projectId: context.projectId,
            sessionId: context.sessionId,
            switchConversation: !!destination,
            active: true,
          };
          try {
            return await activeFileNavigation.run(navigation, () => {
              if (!destination)
                return open(context, execution.request, targetPath);
              const request = {
                id: "yomni.files.navigation",
                projectId: destination.projectId,
                sessionId: destination.sessionId,
                locale: execution.request.locale,
              };
              return runtime.commands.withRetargetedContext(
                execution.context,
                context,
                () => open(context, request, targetPath),
              );
            });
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
