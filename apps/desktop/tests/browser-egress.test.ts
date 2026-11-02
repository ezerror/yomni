import { it, expect } from "vitest";
import { request } from "node:http";
import { connect, type Socket } from "node:net";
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

it("accepts more than 128 browser connections and releases them with the operation", async () => {
  const controller = new AbortController();
  const proxy = await browserEgress(controller.signal);
  const endpoint = new URL(proxy.url);
  const sockets: Socket[] = [];
  try {
    await Promise.all(
      Array.from(
        { length: 140 },
        () =>
          new Promise<void>((resolve, reject) => {
            const socket = connect(Number(endpoint.port), endpoint.hostname);
            sockets.push(socket);
            socket.once("error", reject);
            socket.once("connect", resolve);
          }),
      ),
    );
    const responses = await Promise.all(
      sockets.map(
        (socket) =>
          new Promise<string>((resolve, reject) => {
            let response = "";
            socket.on("data", (chunk) => {
              response += chunk.toString();
            });
            socket.once("end", () => resolve(response));
            socket.once("error", reject);
            socket.write(
              "GET http://127.0.0.1/ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
            );
          }),
      ),
    );
    expect(responses).toHaveLength(140);
    expect(
      responses.every((response) => response.startsWith("HTTP/1.1 502")),
    ).toBe(true);
  } finally {
    controller.abort();
    proxy.close();
    for (const socket of sockets) socket.destroy();
  }
});
