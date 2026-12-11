import {
  BROWSER_OPEN_CAPABILITY,
  BROWSER_OPEN_COMMAND_SCHEMA,
  browserLoopbackTarget,
  normalizeBrowserUrl,
  type BrowserLoopbackTarget,
  type OpenBrowserCommandInput,
  type PluginCommandExecution,
} from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";

interface BrowserNavigationPorts {
  forwardLoopback(
    processId: string,
    target: BrowserLoopbackTarget,
    execution: PluginCommandExecution,
    signal: AbortSignal,
  ): Promise<number>;
  openExternal(url: string): Promise<void>;
}

export function registerBrowserNavigation(
  runtime: PluginRuntime,
  ports?: BrowserNavigationPorts,
): void {
  const signal = new AbortController().signal;
  const allowed = [{ id: "yomni.host.browser.open", version: 1 }];
  runtime.providers.register(
    "yomni.host.browser",
    [BROWSER_OPEN_CAPABILITY],
    [],
    signal,
    true,
  );
  runtime.commands.register(
    "yomni.host.browser",
    [
      {
        id: "yomni.host.browser.open",
        title: "Open web page",
        visibility: "public",
        readOnly: false,
        requiredPermissions: [],
        inputSchema: BROWSER_OPEN_COMMAND_SCHEMA,
        async run(input, execution) {
          const { url: address, workspaceProcessId, destination } = input as OpenBrowserCommandInput;
          const url = normalizeBrowserUrl(address);
          const target = workspaceProcessId ? browserLoopbackTarget(new URL(url)) : undefined;
          const forward = target && workspaceProcessId
            ? async (_input: unknown, signal: AbortSignal) => {
                if (!ports) throw new Error("Workspace browser routing unavailable");
                const port = await ports.forwardLoopback(workspaceProcessId, target, execution, signal);
                signal.throwIfAborted();
                if (!Number.isInteger(port) || port < 1 || port > 65_535)
                  throw new Error("Workspace listener unavailable");
                const local = new URL(url);
                if (target.host !== "localhost")
                  local.hostname = target.host === "::1" ? "[::1]" : "127.0.0.1";
                local.port = String(port);
                return { url: local.href };
              }
            : undefined;
          if (destination === "system") {
            if (!ports || !forward) throw new Error("Workspace browser routing unavailable");
            const { signal } = execution.context;
            const local = await forward(undefined, signal);
            signal.throwIfAborted();
            await ports.openExternal(local.url);
            return { opened: true };
          }
          return (
            (await runtime.providers.execute(
              "yomni.host.browser",
              "yomni.host.browser.open",
              1,
              { url },
              execution.context,
              execution.request,
              allowed,
              undefined,
              execution.context.signal,
              forward,
            )) ?? { opened: false }
          );
        },
      },
    ],
    signal,
    true,
    (context) =>
      runtime.providers.isAvailable(
        "yomni.host.browser",
        "yomni.host.browser.open",
        1,
        context,
        {
          id: "browser.navigation",
          sessionId: context.sessionId,
          locale: "en",
        },
        allowed,
      ),
  );
}
