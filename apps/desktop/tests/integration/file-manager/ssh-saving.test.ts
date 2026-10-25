import { it, expect } from "vitest";
import { installRemoteWorkspaceTransport } from "@anypal/plugin-sdk/workspace-transport";
import { panel } from "./command-panel-fixture";

it("passes content versions and workspace boundaries to remote saves and uses exclusive rename", async () => {
  const calls: { operation: string; args: unknown[] }[] = [];
  const version = {
    exists: true,
    size: 5,
    mtimeMs: 1000,
    mode: 0o100644,
    sha256: "content-hash",
  };
  const uninstall = installRemoteWorkspaceTransport({
    async file(operation, args) {
      calls.push({ operation, args });
      if (operation === "realpath") return args[0];
      if (operation === "stat" || operation === "lstat")
        return {
          isFile: () => true,
          isDirectory: () => false,
          isSymbolicLink: () => false,
          size: 5,
          mtimeMs: 1000,
        };
      if (operation === "readdir") return [];
      if (operation === "readFile") return "";
      if (operation === "readVersion")
        return { content: Buffer.from("first"), version };
      if (operation === "writeVersion")
        return { version: { ...version, sha256: "new-hash" } };
      if (operation === "renameExclusive") return;
      throw new Error(`Unexpected operation: ${operation}`);
    },
    spawn() {
      throw new Error("unused");
    },
    async pty() {
      throw new Error("unused");
    },
  });
  try {
    const p = await panel("ssh://test/project");
    const view = await p.run("read", { path: "a.txt" });
    expect(JSON.parse(view.result.version)).toEqual(version);
    await p.run("save", {
      path: "a.txt",
      content: "saved",
      version: JSON.stringify(version),
    });
    const save = calls.find((call) => call.operation === "writeVersion")!;
    expect(save.args[0]).toBe("ssh://test/project/a.txt");
    expect(save.args[1]).toMatchObject({
      expectedVersion: version,
      workspaceRoot: p.context.workspacePath,
      signal: expect.any(AbortSignal),
    });
    await p.run("rename", { path: "a.txt", target: "b.txt" });
    expect(calls.some((call) => call.operation === "renameExclusive")).toBe(
      true,
    );
    expect(
      calls.some(
        (call) => call.operation === "writeFile" || call.operation === "rename",
      ),
    ).toBe(false);
  } finally {
    uninstall();
  }
});
