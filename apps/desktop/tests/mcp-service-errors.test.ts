import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectorsOwnerFixture } from "./fixtures/connectors-owner";
it("distinguishes missing configuration from a retryable live connection failure through the owner service", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-connectors-errors-"));
  const f = await connectorsOwnerFixture(root);
  try {
    await expect(f.mcp.connect("missing")).rejects.toMatchObject({
      code: "NOT_FOUND",
      source: "connectors",
      retryable: false,
    });
    const id = await f.mcp.save({
      name: "Unavailable",
      url: "http://127.0.0.1:1/mcp",
    });
    await expect(f.mcp.connect(id)).rejects.toMatchObject({
      code: "CONNECTION_FAILED",
      source: "connectors",
      retryable: true,
    });
    expect((await f.mcp.list())[0]).toMatchObject({
      id,
      state: "error",
      tools: [],
    });
    await f.mcp.disconnect(id);
    expect((await f.mcp.list())[0]).toMatchObject({
      state: "disconnected",
      enabled: false,
    });
  } finally {
    await f.close();
    await rm(root, { recursive: true, force: true });
  }
});
