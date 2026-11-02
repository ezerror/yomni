import { describe, expect, it, vi } from "vitest";
import { readVersion, writeVersion } from "../src/remote-file-version";
const path = "ssh://test/project/a.txt";
function fixture() {
  const contents = new Map([[path, Buffer.from("first")]]);
  const calls: string[] = [];
  let afterWrite = () => {};
  const files = {
    file: vi.fn(async (operation: string, args: any[]): Promise<any> => {
      calls.push(operation);
      const [target, value] = args;
      const missing = () => {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      };
      switch (operation) {
        case "lstat":
          return contents.has(target)
            ? {
                size: contents.get(target)!.length,
                mtimeMs: 1000,
                mode: 0o100640,
                isFile: () => true,
              }
            : missing();
        case "readFile":
          return contents.get(target) ?? missing();
        case "open": {
          if (contents.has(target))
            throw Object.assign(new Error("exists"), { code: "EEXIST" });
          contents.set(target, Buffer.alloc(0));
          return {
            write: async (data: Buffer) => {
              contents.set(
                target,
                Buffer.concat([contents.get(target)!, data]),
              );
              afterWrite();
            },
            chmod: vi.fn(),
            sync: vi.fn(),
            close: vi.fn(),
          };
        }
        case "rename":
          contents.set(value, contents.get(target)!);
          contents.delete(target);
          return;
        case "unlink":
          contents.delete(target);
          return;
        case "writeFile":
          if (contents.has(target))
            throw Object.assign(new Error("exists"), { code: "EEXIST" });
          contents.set(target, value);
          return;
        default:
          throw new Error(operation);
      }
    }),
  };
  return {
    files,
    contents,
    calls,
    duringWrite: (fn: () => void) => {
      afterWrite = fn;
    },
  };
}
describe("Snow remote file version protocol", () => {
  it("reads a complete large file by default and permits caller limits above the former host ceiling", async () => {
    const { files, contents } = fixture();
    const content = Buffer.alloc(33 * 1024 * 1024, "x");
    contents.set(path, content);
    expect((await readVersion(files, path)).content).toBe(content);
    expect((await readVersion(files, path, 64 * 1024 * 1024)).content).toBe(
      content,
    );
    await expect(readVersion(files, path, 32 * 1024 * 1024)).rejects.toThrow(
      "size limit",
    );
  });
  it("checks caller read limits before transferring oversized content", async () => {
    const { files, calls } = fixture();
    await expect(readVersion(files, path, 2)).rejects.toThrow("size limit");
    expect(calls).not.toContain("readFile");
  });
  it("detects same-size same-second external edits by content hash", async () => {
    const { files, contents, calls } = fixture();
    const previous = await readVersion(files, path);
    contents.set(path, Buffer.from("other"));
    await expect(
      writeVersion(files, path, {
        content: "saved",
        expectedVersion: previous.version,
      }),
    ).rejects.toMatchObject({ code: "SSH_FILE_CONFLICT" });
    expect(calls).not.toContain("open");
    expect(contents.get(path)?.toString()).toBe("other");
  });
  it("checks again after staging and cleans up when a competing writer changes the file", async () => {
    const { files, contents, duringWrite } = fixture();
    const previous = await readVersion(files, path);
    duringWrite(() => contents.set(path, Buffer.from("other")));
    await expect(
      writeVersion(files, path, {
        content: "saved",
        expectedVersion: previous.version,
      }),
    ).rejects.toMatchObject({ code: "SSH_FILE_CONFLICT" });
    expect([...contents.keys()]).toEqual([path]);
    expect(contents.get(path)?.toString()).toBe("other");
  });
  it("verifies saved bytes and reports best-effort replacement guarantees", async () => {
    const { files, contents } = fixture();
    const previous = await readVersion(files, path);
    const result = await writeVersion(files, path, {
      content: "saved 中文",
      expectedVersion: previous.version,
    });
    expect(result.guarantee).toBe("atomic_best_effort");
    expect(result.durability).toEqual({ fsynced: true, posixRename: true });
    expect(result.version.sha256).toBe(
      (await readVersion(files, path)).version.sha256,
    );
    expect([...contents.keys()]).toEqual([path]);
  });
  it("never truncates the destination if atomic replacement is unsupported", async () => {
    const { files, contents } = fixture();
    const previous = await readVersion(files, path);
    const execute = files.file.getMockImplementation()!;
    files.file.mockImplementation(async (operation, args) => {
      if (operation === "rename")
        throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" });
      return execute(operation, args);
    });
    await expect(
      writeVersion(files, path, {
        content: "saved",
        expectedVersion: previous.version,
      }),
    ).rejects.toThrow("unsupported");
    expect(contents.get(path)?.toString()).toBe("first");
    expect([...contents.keys()]).toEqual([path]);
  });
  it("does not overwrite a concurrently created new file", async () => {
    const { files, contents } = fixture();
    contents.delete(path);
    const execute = files.file.getMockImplementation()!;
    files.file.mockImplementation(async (operation, args) => {
      if (operation === "writeFile")
        contents.set(path, Buffer.from("external"));
      return execute(operation, args);
    });
    await expect(
      writeVersion(files, path, {
        content: "saved",
        expectedVersion: { exists: false },
      }),
    ).rejects.toThrow("exists");
    expect(contents.get(path)?.toString()).toBe("external");
  });
});
