import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
export function parseWindowsProxy(text: string): string {
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(text)) return "";
  const server = text.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)?.[1]?.trim();
  if (!server) return "";
  const selected = server.includes("=")
    ? (server
        .split(";")
        .find((item) => item.startsWith("https="))
        ?.slice(6) ??
      server
        .split(";")
        .find((item) => item.startsWith("http="))
        ?.slice(5))
    : server;
  return selected
    ? selected.includes("://")
      ? selected
      : `http://${selected}`
    : "";
}
/** Custom proxy disabled means Chromium's system default, not forced direct access. */
export async function systemProxy(): Promise<string> {
  if (process.platform === "win32") {
    const { stdout } = await promisify(execFile)(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32/reg.exe"),
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ],
      { encoding: "utf8", timeout: 3000, windowsHide: true },
    );
    const proxy = parseWindowsProxy(stdout);
    if (!proxy && /AutoConfigURL\s+REG_SZ\s+\S+/i.test(stdout))
      throw new Error(
        "SYSTEM_PROXY_PAC: configure an explicit HTTP proxy for web search",
      );
    return proxy;
  }
  return (
    process.env.HTTPS_PROXY ??
    process.env.https_proxy ??
    process.env.HTTP_PROXY ??
    process.env.http_proxy ??
    ""
  );
}
