import { expect, it, vi } from "vitest";
import { createServer, request } from "node:http";
import { connect, createServer as tcpServer } from "node:net";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
import { browserEgress } from "../../../packages/plugin-sdk/src/browser/egress";
it("delegates public hostname resolution to the configured upstream proxy", async () => {
  const page = createServer((_req, res) => res.end("proxy fixture"));
  const upstream = createServer();
  const targets: string[] = [];
  upstream.on("connect", (req, client, head) => {
    targets.push(req.url!);
    const socket = connect(
      (page.address() as { port: number }).port,
      "127.0.0.1",
      () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) socket.write(head);
        client.pipe(socket);
        socket.pipe(client);
      },
    );
    client.on("close", () => socket.destroy());
    socket.on("close", () => client.destroy());
  });
  await Promise.all([
    new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve)),
    new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve)),
  ]);
  const controller = new AbortController();
  const proxy = await browserEgress(
    controller.signal,
    `http://127.0.0.1:${(upstream.address() as { port: number }).port}`,
  );
  try {
    const content = await new Promise<string>((resolve, reject) => {
      const req = request(
        proxy.url,
        { path: "http://example.com/page", headers: { Host: "example.com" } },
        (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => resolve(body));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(content).toBe("proxy fixture");
    expect(targets).toEqual(["example.com:80"]);
  } finally {
    controller.abort();
    proxy.close();
    page.closeAllConnections();
    upstream.closeAllConnections();
    page.close();
    upstream.close();
  }
});

it("re-resolves the application proxy on each browser request and carries HTTP credentials only to the proxy", async () => {
  const authorization: (string | undefined)[] = [];
  const proxy = createServer();
  proxy.on("connect", (req, socket) => {
    authorization.push(req.headers["proxy-authorization"]);
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.once("data", (data) => {
      expect(data.toString()).not.toContain("Proxy-Authorization");
      socket.end(
        "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
      );
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const controller = new AbortController();
  const resolveProxy = vi.fn(
    async () =>
      `http://u:p@127.0.0.1:${(proxy.address() as { port: number }).port}`,
  );
  const egress = await browserEgress(
    controller.signal,
    "http://ignored:1",
    [],
    undefined,
    resolveProxy,
  );
  const get = () =>
    new Promise<string>((resolve, reject) => {
      const req = request(
        egress.url,
        { path: "http://example.com/" },
        (res) => {
          let body = "";
          res.on("data", (part) => (body += part));
          res.on("end", () => resolve(body));
        },
      );
      req.on("error", reject).end();
    });
  try {
    expect(await get()).toBe("ok");
    expect(await get()).toBe("ok");
    expect(resolveProxy.mock.calls).toHaveLength(2);
    expect(authorization).toEqual(["Basic dTpw", "Basic dTpw"]);
  } finally {
    controller.abort();
    egress.close();
    proxy.closeAllConnections();
    proxy.close();
  }
});

it("uses an authenticated SOCKS5 application proxy for browser egress", async () => {
  const targets: string[] = [];
  const proxy = tcpServer((socket) => {
    let phase = 0;
    socket.on("data", (data) => {
      if (phase++ === 0) {
        expect([...data]).toEqual([5, 2, 0, 2]);
        socket.write(Buffer.from([5, 2]));
      } else if (phase === 2) {
        expect([...data]).toEqual([1, 1, 117, 1, 112]);
        socket.write(Buffer.from([1, 0]));
      } else if (phase === 3) {
        targets.push(data.subarray(5, 5 + data[4]!).toString());
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 1, 1]));
      } else {
        socket.end(
          "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nsocks",
        );
      }
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const controller = new AbortController();
  const egress = await browserEgress(
    controller.signal,
    `socks5://u:p@127.0.0.1:${(proxy.address() as { port: number }).port}`,
  );
  try {
    const body = await new Promise<string>((resolve, reject) => {
      const req = request(
        egress.url,
        { path: "http://example.com/" },
        (res) => {
          let result = "";
          res.on("data", (data) => (result += data));
          res.on("end", () => resolve(result));
        },
      );
      req.on("error", reject).end();
    });
    expect(body).toBe("socks");
    expect(targets).toEqual(["example.com"]);
  } finally {
    controller.abort();
    egress.close();
    proxy.close();
  }
});
