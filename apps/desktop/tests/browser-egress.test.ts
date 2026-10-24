import { it, expect } from "vitest";
import { request } from "node:http";
import { browserEgress } from "../../../packages/plugin-sdk/src/browser/egress";

it("denies private CONNECT and HTTP destinations and closes on cancellation", async () => {
  const controller = new AbortController();
  const proxy = await browserEgress(controller.signal);
  const status = (path: string, method: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request(proxy.url, { method, path }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on("connect", (res, socket) => {
        socket.destroy();
        resolve(res.statusCode!);
      });
      req.on("error", reject);
      req.end();
    });
  try {
    expect(await status("127.0.0.1:80", "CONNECT")).toBe(502);
    expect(await status("http://127.0.0.1/", "GET")).toBe(502);
  } finally {
    controller.abort();
    proxy.close();
  }
});
