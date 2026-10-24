import ipaddr from "ipaddr.js";

export function publicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}
export function webUrl(input: string): URL {
  if (input.length > 4000) throw new Error("URL_TOO_LONG");
  const url = new URL(input);
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    (!host.includes(".") && !host.includes(":")) ||
    (ipaddr.isValid(host) && !publicAddress(host))
  )
    throw new Error("URL_BLOCKED: only public HTTP(S) pages are allowed");
  url.hash = "";
  return url;
}
