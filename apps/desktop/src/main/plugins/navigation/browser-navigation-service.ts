import {
  BROWSER_OPEN_CAPABILITY,
  normalizeBrowserUrl,
} from "@anypal/contracts";
import type { PluginRuntime } from "@anypal/plugin-host";
export function registerBrowserNavigation(runtime: PluginRuntime): void {
  const signal = new AbortController().signal;
  const allowed = [{ id: "pal.host.browser.open", version: 1 }];
  runtime.providers.register(
    "pal.host.browser",
    [BROWSER_OPEN_CAPABILITY],
    [],
    signal,
    true,
  );
  runtime.commands.register(
    "pal.host.browser",
    [
      {
        id: "pal.host.browser.open",
        title: "Open web page",
        visibility: "public",
        readOnly: false,
        requiredPermissions: [],
        inputSchema: BROWSER_OPEN_CAPABILITY.inputSchema,
        async run(input, execution) {
          const url = normalizeBrowserUrl((input as { url: string }).url);
          return (
            (await runtime.providers.execute(
              "pal.host.browser",
              "pal.host.browser.open",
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
        "pal.host.browser",
        "pal.host.browser.open",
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
