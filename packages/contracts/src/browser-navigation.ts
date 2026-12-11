import type { PluginCapabilityDefinition } from "./plugin-providers";
export interface OpenBrowserInput {
  url: string;
}
export interface OpenBrowserCommandInput extends OpenBrowserInput {
  /** Resolve a loopback address on the workspace connection of this owned PTY. */
  workspaceProcessId?: string;
  /** System launch is available for a routed workspace address. */
  destination?: "provider" | "system";
}
export interface BrowserLoopbackTarget {
  host: string;
  port: number;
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
export const BROWSER_OPEN_COMMAND_SCHEMA = {
  type: "object",
  properties: {
    url: { type: "string", minLength: 1, maxLength: 4000 },
    workspaceProcessId: { type: "string", minLength: 1, maxLength: 128 },
    destination: { enum: ["provider", "system"] },
  },
  required: ["url"],
  additionalProperties: false,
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

export function browserLoopbackTarget(url: URL): BrowserLoopbackTarget | undefined {
  const name = url.hostname;
  let host: string;
  if (name === "localhost" || name.endsWith(".localhost")) host = "localhost";
  else if (name === "[::1]" || name === "[::]") host = "::1";
  else if (name === "0.0.0.0") host = "127.0.0.1";
  else if (/^127(?:\.\d{1,3}){3}$/.test(name)) host = name;
  else return;
  return { host, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)) };
}
