import { expect, it, vi } from "vitest";
import { createServer, request } from "node:http";
import { connect } from "node:net";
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
