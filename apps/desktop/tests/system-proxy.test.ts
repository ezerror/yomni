import { expect, it } from "vitest";
import { parseWindowsProxy } from "../../../packages/plugin-sdk/src/browser/system-proxy";
it("inherits enabled Windows proxy and prefers the HTTPS endpoint", () => {
  expect(
    parseWindowsProxy(
      "ProxyEnable REG_DWORD 0x1\nProxyServer REG_SZ 127.0.0.1:7897",
    ),
  ).toBe("http://127.0.0.1:7897");
  expect(
    parseWindowsProxy(
      "ProxyEnable REG_DWORD 0x1\nProxyServer REG_SZ http=localhost:80;https=localhost:81",
    ),
  ).toBe("http://localhost:81");
  expect(
    parseWindowsProxy(
      "ProxyEnable REG_DWORD 0x0\nProxyServer REG_SZ localhost:80",
    ),
  ).toBe("");
});
