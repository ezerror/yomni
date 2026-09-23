import { it, expect, vi, beforeAll, afterAll } from "vitest";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
const fixture = vi.hoisted(() => ({
  port: 0,
  addresses: [{ address: "93.184.216.34", family: 4 }],
  pinned: "",
}));
vi.mock("node:dns/promises", () => ({ lookup: async () => fixture.addresses }));
vi.mock("node:https", async () => {
  const http = await import("node:http");
  return {
    request: (
      url: URL,
      options: Parameters<typeof http.request>[1],
      callback: Parameters<typeof http.request>[2],
    ) => {
      const opts = options as import("node:http").RequestOptions;
      opts.lookup!(url.hostname, {}, (_error, address) => {
        fixture.pinned = String(address);
      });
      // Only this test transport routes the validated public URL to an isolated loopback fixture.
      return http.request(
        `http://127.0.0.1:${fixture.port}${url.pathname}`,
        { ...opts, lookup: undefined },
        callback,
      );
    },
  };
});
import {
  publicAddress,
  webUrl,
  readWeb,
} from "../packages/plugin-sdk/src/net";
const server = createServer((request, response) => {
  if (request.url === "/private") {
    response.writeHead(302, { location: "http://127.0.0.1/secret" });
    response.end();
  } else if (request.url === "/loop") {
    response.writeHead(302, { location: "/loop" });
    response.end();
  } else if (request.url === "/slow") {
    /* cancellation destroys the socket */
  } else if (request.url === "/huge") {
    response.writeHead(200, {
      "content-type": "text/html",
      "content-encoding": "gzip",
    });
    response.end(gzipSync("x".repeat(5 * 1024 * 1024)));
  } else {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-encoding": "gzip",
    });
    response.end(gzipSync("<title>Fixture</title><main>正文</main>"));
  }
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fixture.port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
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
it("pins DNS, decodes compressed text, blocks redirects and decompression bombs", async () => {
  const signal = AbortSignal.timeout(5000);
  expect(await readWeb("https://example.com/page", signal)).toMatchObject({
    html: "<title>Fixture</title><main>正文</main>",
    url: "https://example.com/page",
  });
  expect(fixture.pinned).toBe("93.184.216.34");
  await expect(readWeb("https://example.com/private", signal)).rejects.toThrow(
    "URL_BLOCKED",
  );
  await expect(readWeb("https://example.com/loop", signal)).rejects.toThrow(
    "REDIRECT",
  );
  await expect(readWeb("https://example.com/huge", signal)).rejects.toThrow();
  await expect(
    readWeb("https://example.com/slow", AbortSignal.timeout(30)),
  ).rejects.toThrow();
  fixture.addresses = [{ address: "127.0.0.1", family: 4 }];
  await expect(readWeb("https://example.com/", signal)).rejects.toThrow(
    "ADDRESS_BLOCKED",
  );
});
