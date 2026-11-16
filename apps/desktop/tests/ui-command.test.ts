import { expect, it, vi } from "vitest";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

function fixture() {
  let enabled = true;
  const activation = new AbortController();
  const source = new AbortController();
  const commands = new CommandRegistry(
    () => enabled,
    () => ["yomni.fs.read", "yomni.fs.write"],
  );
  const render = vi.fn(async () => ({ title: "Panel", children: [] }));
  const accepted = vi.fn();
  const registry = new UiRegistry(
    () => enabled,
    (owner, id, input, context, request, authority) =>
      commands.executeBound(
        owner,
        id,
        input,
        context,
        request,
        [id],
        0,
        authority?.permissionBudget,
        authority,
      ),
    (owner, id) => !!commands.bound(owner, id).readOnly,
  );
  commands.register(
    "example",
    [
      {
        id: "example.read",
        title: "Read",
        readOnly: true,
        requiredPermissions: ["yomni.fs.read"],
        inputSchema: { type: "object" },
        run: async (input, execution) => {
          execution.onResult?.(accepted);
          return input;
        },
      },
      {
        id: "example.write",
        title: "Write",
        requiredPermissions: ["yomni.fs.write"],
        inputSchema: { type: "object" },
        run: async () => ({ changed: true }),
      },
    ],
    activation.signal,
    false,
  );
  commands.register(
    "yomni.fs",
    [
      {
        id: "yomni.fs.echo",
        title: "Echo",
        visibility: "public",
        readOnly: true,
        requiredPermissions: ["yomni.fs.read"],
        inputSchema: { type: "object" },
        run: async (input, execution) => {
          execution.onResult?.(accepted);
          return input;
        },
      },
    ],
    activation.signal,
    true,
  );
  const declared = ["example.read", "yomni.fs.echo"];
  registry.register(
    "example",
    {
      id: "example.panel",
      slot: "yomni.ui.panel",
      frontend: "main",
      commands: declared,
      requiredPermissions: ["yomni.fs.read"],
      render,
      commandLimits: { maxInputChars: 100, maxResultChars: 20 },
    },
    activation.signal,
  );
  const request = { id: "example.panel", sessionId: "session", locale: "en" };
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "ui",
    signal: source.signal,
  };
  return {
    commands,
    registry,
    request,
    context,
    render,
    accepted,
    activation,
    source,
    declared,
    disable: () => {
      enabled = false;
    },
  };
}

it("returns command data without invoking an action or rendering a view", async () => {
  const f = fixture();
  expect(
    await f.registry.command(f.request, f.context, "example.read", {
      ok: true,
    }),
  ).toEqual({ ok: true });
  expect(f.render).not.toHaveBeenCalled();
  await f.registry.command(f.request, f.context, "yomni.fs.echo", { ok: true });
  expect(f.accepted).toHaveBeenCalledWith(true);
  expect(f.registry.commandChangesState(f.request.id, "example.read")).toBe(
    false,
  );
  await expect(
    f.registry.request(
      { ...f.request, action: { id: "example.read", value: "{}" } },
      f.context,
    ),
  ).rejects.toThrow("UI action unavailable");
});

it("does not accept a result exceeding command limits or settle host resources successfully", async () => {
  const f = fixture();
  await expect(
    f.registry.command(f.request, f.context, "yomni.fs.echo", {
      text: "x".repeat(30),
    }),
  ).rejects.toThrow("Command result too large");
  expect(f.accepted).toHaveBeenCalledWith(false);
  expect(f.render).not.toHaveBeenCalled();
});

it("snapshots the admitted command list and rejects unavailable commands and sources", async () => {
  const f = fixture();
  f.declared.push("example.write");
  await expect(
    f.registry.command(f.request, f.context, "example.write", {}),
  ).rejects.toThrow("unavailable");
  f.disable();
  await expect(
    f.registry.command(f.request, f.context, "example.read", {}),
  ).rejects.toThrow("unavailable");
});

it("checks the surface permission budget even if a plugin admits a broader command", async () => {
  const f = fixture();
  f.registry.register(
    "example",
    {
      id: "example.restricted",
      slot: "yomni.ui.panel",
      frontend: "main",
      commands: ["example.write"],
      requiredPermissions: ["yomni.fs.read"],
      render: f.render,
    },
    f.activation.signal,
  );
  await expect(
    f.registry.command(
      { ...f.request, id: "example.restricted" },
      f.context,
      "example.write",
      {},
    ),
  ).rejects.toThrow();
});

it("revokes pending calls when a source closes, including a handler that ignores cancellation", async () => {
  const f = fixture();
  let finish!: (value: unknown) => void;
  const dispose = f.commands.register(
    "example",
    [
      {
        id: "example.wait",
        title: "Wait",
        requiredPermissions: [],
        inputSchema: { type: "object" },
        run: async () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
    ],
    f.activation.signal,
  );
  f.registry.register(
    "example",
    {
      id: "example.wait-panel",
      slot: "yomni.ui.panel",
      frontend: "main",
      commands: ["example.wait"],
      requiredPermissions: [],
      render: f.render,
    },
    f.activation.signal,
  );
  const pending = f.registry.command(
    { ...f.request, id: "example.wait-panel" },
    f.context,
    "example.wait",
    {},
  );
  const rejected = expect(pending).rejects.toThrow();
  f.source.abort(new Error("Surface closed"));
  finish({ stale: true });
  await rejected;
  dispose();
});
