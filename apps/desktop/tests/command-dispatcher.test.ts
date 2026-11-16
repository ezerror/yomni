import { describe, expect, it } from "vitest";
import type {
  PluginCommandContribution,
  PluginPermission,
} from "@yomni/contracts";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";

const context = () => ({
  projectId: "a",
  sessionId: "s",
  workspacePath: "/a",
  runId: "ui",
  signal: new AbortController().signal,
});
const request = { id: "a.panel", sessionId: "s", locale: "en" };
const command = (
  id: string,
  run: NonNullable<PluginCommandContribution["run"]>,
  extra: Partial<PluginCommandContribution> = {},
): PluginCommandContribution => ({
  id,
  title: id,
  inputSchema: { type: "object", additionalProperties: false },
  requiredPermissions: ["yomni.fs.read"],
  readOnly: true,
  run,
  ...extra,
});
function fixture(
  grants: (owner: string) => readonly PluginPermission[] = () => [
    "yomni.fs.read",
    "yomni.fs.write",
  ],
) {
  const enabled = new Set(["a", "b"]);
  const registry = new CommandRegistry(
    (owner, project) => enabled.has(owner) && project === "a",
    grants,
  );
  const add = (owner: string, commands: PluginCommandContribution[]) =>
    registry.register(owner, commands, new AbortController().signal);
  const run = (id = "a.inspect", scope = context()) =>
    registry.executeBound("a", id, {}, scope, request, [id]);
  return { registry, enabled, add, run };
}

describe("unified command dispatch", () => {
  it("composes A → public B → public A in the original workspace without palette entries", async () => {
    const { registry, add, run } = fixture();
    add("a", [
      command("a.inspect", (_, execution) =>
        execution.command.execute("b.inspect", {}),
      ),
      command(
        "a.read",
        (_, execution) => ({
          workspace: execution.context.workspacePath,
          session: execution.context.sessionId,
        }),
        { visibility: "public" },
      ),
    ]);
    add("b", [
      command(
        "b.inspect",
        (_, execution) => execution.command.execute("a.read", {}),
        { visibility: "public" },
      ),
    ]);
    expect(await run()).toEqual({ workspace: "/a", session: "s" });
    expect(registry.list("a")).toEqual([]);
    await expect(registry.execute("a.inspect", "a", "s")).rejects.toThrow(
      "unavailable",
    );
  });

  it("rejects private and disabled targets", async () => {
    const { add, run, enabled } = fixture();
    add("a", [command("a.inspect", (_, e) => e.command.execute("b.read", {}))]);
    const remove = add("b", [command("b.read", () => "private")]);
    await expect(run()).rejects.toThrow("unavailable");
    remove();
    add("b", [command("b.read", () => "public", { visibility: "public" })]);
    enabled.delete("b");
    await expect(run()).rejects.toThrow("unavailable");
  });

  it("preserves the root permission budget across plugins", async () => {
    const { add, run } = fixture();
    add("a", [
      command("a.inspect", (_, e) => e.command.execute("b.write", {}), {
        readOnly: false,
      }),
    ]);
    add("b", [
      command("b.write", () => "written", {
        visibility: "public",
        readOnly: false,
        requiredPermissions: ["yomni.fs.write"],
      }),
    ]);
    await expect(run()).rejects.toThrow("exceeds caller permissions");
  });

  it.each(["a", "b"])(
    "checks actual grants for %s, independently from the budget",
    async (denied) => {
      const { add, run } = fixture((owner) =>
        owner === denied ? [] : ["yomni.fs.read"],
      );
      add("a", [
        command("a.inspect", (_, e) => e.command.execute("b.read", {})),
      ]);
      add("b", [command("b.read", () => "read", { visibility: "public" })]);
      await expect(run()).rejects.toThrow("permission unavailable");
    },
  );

  it("rejects a write descendant of a read-only root even with a sufficient permission budget", async () => {
    const { add, run } = fixture();
    add("a", [
      command("a.inspect", (_, e) => e.command.execute("b.write", {}), {
        requiredPermissions: ["yomni.fs.write"],
      }),
    ]);
    add("b", [
      command("b.write", () => "written", {
        visibility: "public",
        readOnly: false,
        requiredPermissions: ["yomni.fs.write"],
      }),
    ]);
    await expect(run()).rejects.toThrow("Read-only command");
  });

  it("validates target schemas and preserves authority through deeply nested commands", async () => {
    const { add, run } = fixture();
    add("a", [
      command("a.inspect", (_, e) =>
        e.command.execute("b.read", { unexpected: true }),
      ),
      ...Array.from({ length: 40 }, (_, index) =>
        command(`a.step${index}`, (_, e) =>
          index === 39
            ? "complete"
            : e.command.execute(`a.step${index + 1}`, {}),
        ),
      ),
    ]);
    add("b", [command("b.read", () => "read", { visibility: "public" })]);
    await expect(run()).rejects.toThrow("Invalid command input");
    await expect(run("a.step0")).resolves.toBe("complete");
  });

  it.each(["caller", "target", "workspace"])(
    "cancels a pending cross-plugin call when its %s is revoked",
    async (revoked) => {
      const { add, run } = fixture();
      let finish!: (value: string) => void;
      let signal!: AbortSignal;
      const removeA = add("a", [
        command("a.inspect", (_, e) => e.command.execute("b.read", {})),
      ]);
      const removeB = add("b", [
        command(
          "b.read",
          (_, e) => {
            signal = e.context.signal;
            return new Promise<string>((resolve) => {
              finish = resolve;
            });
          },
          { visibility: "public" },
        ),
      ]);
      const workspace = new AbortController();
      const pending = run("a.inspect", {
        ...context(),
        signal: workspace.signal,
      });
      if (revoked === "caller") removeA();
      else if (revoked === "target") removeB();
      else workspace.abort(new Error("workspace changed"));
      await expect(pending).rejects.toThrow();
      expect(signal.aborted).toBe(true);
      finish("late result");
    },
  );
});
