import { afterEach, expect, it, vi } from "vitest";
const fault = vi.hoisted(() => ({
  at: "",
  after: undefined as (() => Promise<void> | void) | undefined,
}));
vi.mock("@modera/plugin-sdk/workspace-fs", async (original) => {
  const fs = await original<typeof import("@modera/plugin-sdk/workspace-fs")>();
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (to.endsWith(fault.at) && fault.at) {
        fault.at = "";
        throw new Error("Injected publication failure");
      }
      await fs.rename(from, to);
      await fault.after?.();
    },
  };
});
import { mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileTransactions } from "../apps/desktop/src/main/plugins/files/file-transactions";
afterEach(() => {
  fault.at = "";
  fault.after = undefined;
});
async function fixture(
  run: (f: {
    root: string;
    service: FileTransactions;
    controller: AbortController;
    input: Record<string, unknown>;
  }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "host-file-commit-"));
  const service = new FileTransactions(),
    controller = new AbortController();
  try {
    await writeFile(join(root, "source"), "a\nb\n");
    await writeFile(join(root, "target"), "x\n");
    const changes = await Promise.all(
      ["target", "source"].map(async (name, index) => ({
        path: join(root, name),
        expectedVersion: (await service.snapshot(
          join(root, name),
          controller.signal,
        ))!.version,
        content: Buffer.from(index ? "b\n" : "x\na\n").toString("base64"),
      })),
    );
    await run({ root, service, controller, input: { changes } });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
it("rolls back published bytes when a later publication fails", () =>
  fixture(async (f) => {
    fault.at = "source";
    await expect(
      f.service.commit(f.input, f.controller.signal, async (p) => p),
    ).rejects.toThrow("Injected");
    expect(await readFile(join(f.root, "target"), "utf8")).toBe("x\n");
    expect(await readFile(join(f.root, "source"), "utf8")).toBe("a\nb\n");
    expect((await readdir(f.root)).sort()).toEqual(["source", "target"]);
  }));
it("refuses to overwrite an external change during rollback", () =>
  fixture(async (f) => {
    fault.at = "source";
    fault.after = async () => {
      fault.after = undefined;
      await writeFile(join(f.root, "target"), "external");
    };
    await expect(
      f.service.commit(f.input, f.controller.signal, async (p) => p),
    ).rejects.toThrow("rollback unconfirmed");
    expect(await readFile(join(f.root, "target"), "utf8")).toBe("external");
  }));
it("rolls back when cancellation interrupts a batch", () =>
  fixture(async (f) => {
    fault.after = () => {
      fault.after = undefined;
      f.controller.abort(new Error("Cancelled"));
    };
    await expect(
      f.service.commit(f.input, f.controller.signal, async (p) => p),
    ).rejects.toThrow();
    expect(await readFile(join(f.root, "target"), "utf8")).toBe("x\n");
  }));
it("serializes overlapping commits so only one old version is accepted", () =>
  fixture(async (f) => {
    const values = await Promise.allSettled([
      f.service.commit(f.input, f.controller.signal, async (p) => p),
      f.service.commit(f.input, f.controller.signal, async (p) => p),
    ]);
    expect(values.map((v) => v.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
  }));
it("removes newly published outputs and only its empty parent directories on failure", () =>
  fixture(async (f) => {
    const changes = f.input.changes as any[];
    changes[0] = {
      path: join(f.root, "nested/deep/new"),
      expectedVersion: null,
      content: "YQ==",
    };
    fault.at = "source";
    await expect(
      f.service.commit(f.input, f.controller.signal, async (p) => p),
    ).rejects.toThrow("Injected");
    expect((await readdir(f.root)).sort()).toEqual(["source", "target"]);
    expect(await readFile(join(f.root, "source"), "utf8")).toBe("a\nb\n");
  }));
