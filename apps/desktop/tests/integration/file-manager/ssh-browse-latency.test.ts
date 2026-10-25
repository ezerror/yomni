import { expect, it } from "vitest";
import { installRemoteWorkspaceTransport } from "@anypal/plugin-sdk/workspace-transport";
import { panel } from "./command-panel-fixture";

it("keeps simultaneous command results separate without rereading an open resource", async () => {
  const calls: { operation: string; path: unknown }[] = [];
  const stop = installRemoteWorkspaceTransport({
    async file(operation, args) {
      calls.push({ operation, path: args[0] });
      if (operation === "realpath") return args[0];
      if (operation === "readFile") return "";
      if (operation === "readdir") return [];
      if (operation === "stat" || operation === "lstat")
        return {
          isFile: () => !String(args[0]).endsWith("/project"),
          isDirectory: () => String(args[0]).endsWith("/project"),
          isSymbolicLink: () => false,
          size: 4,
        };
      if (operation === "readVersion")
        return {
          content: Buffer.from("text"),
          version: { exists: true, size: 4, sha256: "hash" },
        };
      throw new Error("Unexpected remote request " + operation);
    },
    spawn() {
      throw Error("unused");
    },
    async pty() {
      throw Error("unused");
    },
  });
  try {
    const p = await panel("ssh://test/project");
    const request = {
      ...p.request,
      resource: JSON.stringify({ path: "a.txt" }),
    };
    expect((await p.render(request)).data).toMatchObject({
      resourceFile: { content: "text" },
    });
    calls.length = 0;
    const [first, second] = await Promise.all([
      p.run("list", { path: "one" }, request),
      p.run("list", { path: "two" }, { ...request }, { ...p.context }),
    ]);
    expect(first.result.path).toBe("one");
    expect(second.result.path).toBe("two");
    expect(calls.some((c) => c.operation === "readVersion")).toBe(false);
    expect(
      calls
        .filter((c) => c.operation === "readdir")
        .map((c) => c.path)
        .sort(),
    ).toEqual(["ssh://test/project/one", "ssh://test/project/two"]);
  } finally {
    stop();
  }
});
it("expands and refreshes only the requested remote directory without per-entry stats", async () => {
  const calls: { operation: string; path: unknown }[] = [];
  const stop = installRemoteWorkspaceTransport({
    async file(operation, args) {
      calls.push({ operation, path: args[0] });
      if (operation === "realpath") return args[0];
      if (operation === "stat" || operation === "lstat")
        return {
          isFile: () => true,
          isDirectory: () => false,
          isSymbolicLink: () => false,
          size: 10,
        };
      if (operation === "readFile") return "hidden.txt";
      if (operation === "readdir")
        return ["visible.txt", "hidden.txt"].map((name) => ({
          name,
          size: 10,
          isDirectory: () => false,
          isFile: () => true,
          isSymbolicLink: () => false,
        }));
      throw new Error("Unexpected remote request " + operation);
    },
    spawn() {
      throw Error("unused");
    },
    async pty() {
      throw Error("unused");
    },
  });
  try {
    const p = await panel("ssh://test/project");
    expect((await p.render()).data).toMatchObject({
      rootEntries: [{ name: "visible.txt" }],
    });
    calls.length = 0;
    expect((await p.run("list", { path: "folder" })).result).toMatchObject({
      path: "folder",
      entries: [{ name: "visible.txt" }],
    });
    expect(calls.filter((c) => c.operation === "readdir")).toEqual([
      { operation: "readdir", path: "ssh://test/project/folder" },
    ]);
    expect(
      calls.some(
        (c) =>
          (c.operation === "stat" || c.operation === "statIdentity") &&
          /visible\.txt$/.test(String(c.path)),
      ),
    ).toBe(false);
    calls.length = 0;
    expect((await p.run("list", { path: "" })).result.entries).toEqual([
      expect.objectContaining({ name: "visible.txt" }),
    ]);
    expect(calls.filter((c) => c.operation === "readdir")).toEqual([
      { operation: "readdir", path: "ssh://test/project" },
    ]);
  } finally {
    stop();
  }
});
