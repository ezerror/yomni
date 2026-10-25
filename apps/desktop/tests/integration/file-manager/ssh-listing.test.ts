import { it, expect } from "vitest";
import { installRemoteWorkspaceTransport } from "@anypal/plugin-sdk/workspace-transport";
import { panel } from "./command-panel-fixture";
it("uses SFTP listing metadata for file sizes without per-file stat requests", async () => {
  const operations: string[] = [];
  const stats: unknown[] = [];
  const uninstall = installRemoteWorkspaceTransport({
    async file(operation, args) {
      operations.push(operation);
      if (operation === "realpath") return args[0];
      if (operation === "stat" || operation === "lstat") {
        stats.push(args[0]);
        return {
          isFile: () => true,
          isDirectory: () => false,
          isSymbolicLink: () => false,
          size: 0,
        };
      }
      if (operation === "open")
        throw Object.assign(new Error("missing ignore file"), {
          code: "ENOENT",
        });
      if (operation === "readFile")
        throw Object.assign(new Error("missing ignore file"), {
          code: "ENOENT",
        });
      if (operation === "readdir")
        return Array.from({ length: 100 }, (_, index) => ({
          name: `a${index}.txt`,
          size: index,
          isDirectory: () => false,
          isFile: () => true,
          isSymbolicLink: () => false,
        }));
      throw new Error(`Unexpected remote request: ${operation}`);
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
    const view = await p.render();
    const entries = (view.data as any).rootEntries;
    expect(entries).toHaveLength(100);
    expect(entries.find((entry: any) => entry.name === "a99.txt").size).toBe(
      99,
    );
    expect(
      operations.filter((operation) => operation === "readdir"),
    ).toHaveLength(1);
    expect(stats.some((path) => /a\d+\.txt$/.test(String(path)))).toBe(false);
    expect(operations).not.toContain("statIdentity");
  } finally {
    uninstall();
  }
});
