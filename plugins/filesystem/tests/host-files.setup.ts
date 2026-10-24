import { vi } from "vitest";
import { fileCommandTestHost } from "./test-host";
// Integration harness injects a public command client; this file imports no host internals.
vi.mock("../src/files", async (original) => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const selected = new AsyncLocalStorage<any>();
  const actual = await original<typeof import("../src/files")>();
  const client = fileCommandTestHost().commands;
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
