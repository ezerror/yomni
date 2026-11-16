import type { PluginCapabilityDefinition } from "./plugin-providers";
export interface OpenBrowserInput {
  url: string;
}
export interface OpenBrowserResult {
  opened: boolean;
}
export const BROWSER_OPEN_CAPABILITY: PluginCapabilityDefinition = {
  id: "yomni.host.browser.open",
  version: 1,
  title: "Open web pages",
  approval: { fields: [{ key: "url", label: "URL", format: "text" }] },
  locales: { zh: { title: "打开网页", labels: { url: "网址" } } },
  inputSchema: {
    type: "object",
    properties: { url: { type: "string", minLength: 1, maxLength: 4000 } },
    required: ["url"],
    additionalProperties: false,
  },
};
/** Web navigation never accepts executable/local schemes or embedded credentials. */
export function normalizeBrowserUrl(value: string): string {
  const url = new URL(value.startsWith("//") ? `https:${value}` : value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Invalid web URL");
  return url.href;
}
