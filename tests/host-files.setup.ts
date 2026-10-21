import { vi } from "vitest";
// Domain-only adapter; host tests cover actual authorization and admission.
vi.mock("../src/files", async (original) => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const selected = new AsyncLocalStorage<any>();
  const actual = await original<typeof import("../src/files")>();
  const fs = await import("@pal/plugin-sdk/workspace-fs");
  const { FileTransactions } =
    await import("@modera-host/../apps/desktop/src/main/plugins/files/file-transactions");
  const { readFileChunk } =
    await import("@modera-host/../apps/desktop/src/main/plugins/files/file-preview-service");
  const transactions = new FileTransactions();
  const signal = new AbortController().signal;
  const client = {
    async execute(id: string, raw: unknown): Promise<any> {
      const input = raw as any;
      if (input.operation === "snapshot")
        return transactions.snapshot(input.path, signal, input.maxBytes);
      if (input.operation === "commit")
        return transactions.commit(input, signal, async (path) => path);
      if (input.operation === "readChunk")
        return readFileChunk(
          input.path,
          input.offset,
          input.length,
          signal,
          input.expectedVersion,
          input.expectedIdentity,
        );
      if (input.operation === "realpath") return fs.realpath(input.path);
      if (input.operation === "stat") {
        const s = await fs.stat(input.path);
        return {
          size: s.size,
          mtimeMs: s.mtimeMs,
          ctimeMs: s.ctimeMs,
          dev: s.dev,
          ino: s.ino,
          nlink: s.nlink,
          mode: s.mode,
          file: s.isFile?.() ?? false,
          directory: s.isDirectory?.() ?? false,
          symlink: s.isSymbolicLink?.() ?? false,
        };
      }
      if (input.operation === "list")
        return (await fs.readdir(input.path, { withFileTypes: true })).map(
          (e) => ({
            name: e.name,
            file: e.isFile(),
            directory: e.isDirectory(),
            symlink: e.isSymbolicLink(),
          }),
        );
      if (id === "pal.fs.read")
        return {
          content: (await fs.readFile(input.path)).toString(
            input.encoding ?? "utf8",
          ),
        };
      throw new Error("Unsupported test command");
    },
  };
  return Object.fromEntries(
    Object.entries(actual).map(([name, fn]) => [
      name,
      typeof fn === "function" && name !== "withFileCommands"
        ? async (...args: unknown[]) => {
            const result = await actual.withFileCommands(
              selected.getStore() ?? client,
              () => (fn as Function)(...args),
            );
            if (name === "open")
              return Object.fromEntries(
                Object.entries(result).map(([key, value]) => [
                  key,
                  typeof value === "function"
                    ? (...params: unknown[]) =>
                        actual.withFileCommands(
                          selected.getStore() ?? client,
                          () => (value as Function)(...params),
                        )
                    : value,
                ]),
              );
            return result;
          }
        : name === "withFileCommands"
          ? (commands: any, run: any) =>
              selected.run(commands, () =>
                actual.withFileCommands(commands, run),
              )
          : fn,
    ]),
  );
});
