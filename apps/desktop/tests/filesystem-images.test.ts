import { ResourceLifetime } from "@anypal/plugin-host";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { builtPlugin } from "./built-plugin";
import { ToolExecutor, ToolRegistry } from "@anypal/agent-host";
import { openAiMessages, anthropicMessages } from "./fixtures/model-wire";
function pixelPng() {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const length = Buffer.alloc(4),
      checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
it("passes a real filesystem image through the installed plugin, executor and provider wires", async () => {
  const root = await mkdtemp(join(tmpdir(), "filesystem-images-"));
  try {
    await writeFile(join(root, "pixel.png"), pixelPng());
    const plugin = await builtPlugin("filesystem");
    const grants = new Set<"pal.fs.read">(["pal.fs.read"]);
    const contributions = await plugin.module.activate({
      lifetime: new ResourceLifetime(),
      pluginId: "pal.filesystem",
      storagePath: root,
      resourcePath: plugin.resourcePath,
      grantedPermissions: grants,
      signal: new AbortController().signal,
    });
    const registry = new ToolRegistry();
    registry.register("pal.filesystem", contributions!.tools![0]!);
    const executor = new ToolExecutor(registry, async () => true, grants);
    const output = await executor.execute(
      { id: "image", name: "filesystem_read", input: { path: "pixel.png" } },
      {
        workspacePath: root,
        sessionId: "s",
        runId: "r",
        signal: new AbortController().signal,
      },
    );
    const images = executor.completedCall("s", "image")?.images;
    expect(JSON.parse(output)).toMatchObject({ type: "image" });
    expect(images).toHaveLength(1);
    const messages = [
      {
        id: "result",
        role: "tool" as const,
        content: output,
        ...(images ? { images } : {}),
        toolCallId: "image",
        createdAt: "",
      },
    ];
    expect(JSON.stringify(await openAiMessages(messages))).toContain(
      "image_url",
    );
    expect(JSON.stringify(await anthropicMessages(messages))).toContain(
      '"media_type":"image/png"',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
