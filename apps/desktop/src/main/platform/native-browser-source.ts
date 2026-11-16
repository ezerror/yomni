import type { PluginPermissionDefinition } from "@yomni/contracts";
import type { PluginSource } from "@yomni/plugin-host";
import { DESKTOP_DATA_OWNER } from "../plugins/embedded/desktop-data";

export const NATIVE_BROWSER_OWNER = "yomni.native-browser";

/** Native page context uses the declared desktop conversation client. */
export function nativeBrowserSource(): PluginSource {
  const permissions: readonly PluginPermissionDefinition[] = [
    {
      id: "yomni.browser.control",
      title: "Control browser pages",
      description: "Open and control browser pages in a conversation",
      scope: "global",
    },
  ];
  return {
    manifest: {
      id: NATIVE_BROWSER_OWNER,
      name: "Native browser pages",
      locales: { zh: { name: "原生浏览器页面" } },
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.browser.control"],
      contributions: ["permissions"],
      dependencies: [{ id: DESKTOP_DATA_OWNER, version: "1.0.0" }],
      declarations: {
        provides: {
          permissions,
          access: [
            {
              id: `${NATIVE_BROWSER_OWNER}.control`,
              title: permissions[0]!.title,
              description: permissions[0]!.description,
              locales: {
                zh: {
                  title: "控制浏览器页面",
                  description: "在会话中打开和控制浏览器页面",
                },
              },
              group: {
                id: NATIVE_BROWSER_OWNER,
                title: "Native browser pages",
                locales: { zh: { title: "原生浏览器页面" } },
              },
              effect: "execute",
              scope: "global",
              target: { kind: "permission", id: "yomni.browser.control" },
            },
          ],
        },
      },
    },
    load: async () => ({ activate: async () => ({ permissions }) }),
  };
}
