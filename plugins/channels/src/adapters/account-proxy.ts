import { ProxyAgent } from "undici";
import { HttpsProxyAgent } from "https-proxy-agent";
import type { ChannelAccount } from "../types";
import { field } from "./enterprise-common";

/** Per-account HTTP and WebSocket egress, disposed with its adapter scope. */
export function accountProxy(account: ChannelAccount, signal: AbortSignal) {
  const input = field(account, "http_proxy");
  if (!input) return { request: {} as RequestInit, websocket: undefined };
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("Use an HTTP or HTTPS proxy URL.");
  const credentials = field(account, "http_proxy_auth");
  if (credentials) {
    const colon = credentials.indexOf(":");
    if (colon < 0)
      throw new Error("Enter proxy credentials as username:password.");
    url.username = credentials.slice(0, colon);
    url.password = credentials.slice(colon + 1);
  }
  const auth = url.username
    ? `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString("base64")}`
    : undefined;
  const websocket = new HttpsProxyAgent(url.toString());
  url.username = "";
  url.password = "";
  const dispatcher = new ProxyAgent({ uri: url.toString(), token: auth });
  const dispose = () => {
    websocket.destroy();
    void dispatcher.destroy().catch(() => {});
  };
  signal.addEventListener("abort", dispose, { once: true });
  if (signal.aborted) dispose();
  return { request: { dispatcher } as RequestInit, websocket };
}
