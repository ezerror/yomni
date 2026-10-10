import { pluginPath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { generateKeyPairSync, verify, createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
it("prepares a signed release with an independently verifiable package without publishing", async () => {
  const output = await mkdtemp(join(tmpdir(), "modera-release-"));
  try {
    const keys = generateKeyPairSync("ed25519");
    const keyPath = join(output, "signing.pem");
    await writeFile(
      keyPath,
      keys.privateKey.export({ type: "pkcs8", format: "pem" }),
    );
    await exec(process.execPath, [
      resolve("core/packages/plugin-build/dist/package.mjs"),
      "release",
      pluginPath("todo"),
      "--repo",
      "example/modera-plugins",
      "--tag",
      "v1",
      "--key",
      keyPath,
      "--out",
      output,
    ]);
    const envelope = JSON.parse(
      await readFile(join(output, "catalog.json"), "utf8"),
    );
    const payload = Buffer.from(envelope.payload, "base64");
    expect(
      verify(
        null,
        payload,
        keys.publicKey,
        Buffer.from(envelope.signature, "base64"),
      ),
    ).toBe(true);
    const entry = JSON.parse(payload).entries[0];
    const bytes = await readFile(
      join(output, new URL(entry.url).pathname.split("/").pop()),
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
    const archive = JSON.parse(gunzipSync(bytes));
    expect(archive.format).toBe(1);
    expect(archive.files["plugin.json"]).toBeTruthy();
    expect(
      Object.keys(archive.files).some(
        (name) => name.includes("signing") || name.endsWith(".pem"),
      ),
    ).toBe(false);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 30_000);
it("prepares a repository release without a signing key and defaults the tag to the plugin version", async () => {
  const output = await mkdtemp(join(tmpdir(), "modera-unsigned-release-"));
  try {
    await exec(process.execPath, [
      resolve("core/packages/plugin-build/dist/package.mjs"),
      "release",
      pluginPath("todo"),
      "--repo",
      "modera-ai/plugin-todo",
      "--out",
      output,
    ]);
    const metadata = JSON.parse(
      await readFile(join(output, "plugin-release.json"), "utf8"),
    );
    expect(metadata.repository).toBe("modera-ai/plugin-todo");
    const entry = metadata.entries[0];
    expect(metadata.tag).toBe(`v${entry.manifest.version}`);
    const bytes = await readFile(
      join(output, new URL(entry.url).pathname.split("/").pop()),
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
    expect(bytes.length).toBe(entry.bytes);
    await expect(
      readFile(join(output, "market-source.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 30_000);
