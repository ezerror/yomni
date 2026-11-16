import { BROWSER_OPEN_CAPABILITY, normalizeBrowserUrl } from "@yomni/contracts";
import type { PluginRuntime } from "@yomni/plugin-host";
export function registerBrowserNavigation(runtime: PluginRuntime): void {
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
        inputSchema: BROWSER_OPEN_CAPABILITY.inputSchema,
        async run(input, execution) {
          const url = normalizeBrowserUrl((input as { url: string }).url);
          return (
            (await runtime.providers.execute(
              "yomni.host.browser",
              "yomni.host.browser.open",
              1,
              { url },
              execution.context,
              execution.request,
              allowed,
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
