import { expect, test } from "vitest";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { LanguageClient } from "../src/client";
import { parseServers } from "../src/index";

const config = {
  id: "fixture",
  command: process.execPath,
  args: [resolve("plugins/lsp/tests/server.cjs")],
  languageId: "typescript",
  extensions: [".ts"],
};
test("handshakes, decodes fragmented frames, syncs document versions and handles cancellation", async () => {
  const scope = new AbortController();
  const client = new LanguageClient(config, process.cwd(), scope.signal);
  try {
    await client.ready;
    expect(client.capabilities.hoverProvider).toBe(true);
    const uri = pathToFileURL(resolve("example.ts")).href;
    expect(client.sync(uri, "const x = 1")).toBe(1);
    expect(client.sync(uri, "const x = 1")).toBe(1);
    expect(client.sync(uri, "const x = 2")).toBe(2);
    for (let i = 0; i < 20 && !client.pushedDiagnostics(uri); i++)
      await delay(20);
    expect(client.pushedDiagnostics(uri)).toEqual({
      version: 2,
      items: [{ message: "current" }],
    });
    const result = await client.request(
      "textDocument/hover",
      { position: { line: 0, character: 4 } },
      scope.signal,
    );
    expect(result.contents).toBe("hover");
    const request = new AbortController();
    const waiting = client.request("wait", {}, request.signal);
    request.abort();
    await expect(waiting).rejects.toThrow("cancelled");
    await expect(client.request("wait", {}, scope.signal, 20)).rejects.toThrow(
      "timed out",
    );
  } finally {
    scope.abort();
  }
  expect(client.alive).toBe(false);
});
test("malformed oversized frames fail pending requests and stop the process", async () => {
  const scope = new AbortController();
  const client = new LanguageClient(config, process.cwd(), scope.signal);
  try {
    await client.ready;
    await expect(client.request("broken", {}, scope.signal)).rejects.toThrow(
      "frame length",
    );
    expect(client.alive).toBe(false);
  } finally {
    scope.abort();
  }
});
test("configuration rejects duplicate identifiers and invalid executable args", () => {
  expect(parseServers(JSON.stringify([config]))).toEqual([config]);
  expect(() => parseServers(JSON.stringify([config, config]))).toThrow();
  expect(() =>
    parseServers(JSON.stringify([{ ...config, args: [1] }])),
  ).toThrow();
});
