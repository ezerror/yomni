import { it, expect } from "vitest";
import { publicAddress, webUrl } from "../../../packages/plugin-sdk/src/net";
it("blocks private, mapped, reserved and credential URLs", () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "100.64.0.1",
    "0.0.0.0",
  ])
    expect(publicAddress(address)).toBe(false);
  for (const url of [
    "file:///secret",
    "http://user:pass@example.com",
    "http://2130706433",
    "http://localhost",
    "http://[::ffff:127.0.0.1]",
  ])
    expect(() => webUrl(url)).toThrow();
});
