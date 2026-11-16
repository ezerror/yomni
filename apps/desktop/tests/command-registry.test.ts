import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";

describe("plugin command registry", () => {
  it("dispatches only opted-in account menu commands with current permissions", async () => {
    let granted = false;
    const registry = new CommandRegistry(
      () => true,
      () => (granted ? ["yomni.storage.read"] : []),
    );
    const run = vi.fn();
    const base = {
      title: "Open",
      inputSchema: { type: "object", additionalProperties: false },
      requiredPermissions: ["yomni.storage.read"],
    };
    const dispose = registry.register(
      "demo",
      [
        { ...base, id: "demo.open", accountMenu: { title: "Open" }, run },
        { ...base, id: "demo.internal", run },
      ],
      new AbortController().signal,
    );
    expect(registry.list("p").map((command) => command.id)).toEqual([
      "demo.open",
    ]);
    await expect(registry.execute("demo.open", "p", "s")).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    granted = true;
    await registry.execute("demo.open", "p", "s");
    expect(run).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        context: expect.objectContaining({ projectId: "p", sessionId: "s" }),
      }),
    );
    await expect(registry.execute("demo.internal", "p", "s")).rejects.toThrow(
      "unavailable",
    );
    dispose();
    await expect(registry.execute("demo.open", "p", "s")).rejects.toThrow(
      "unavailable",
    );
  });
  it("composes private same-owner commands in the same scope without expanding permissions", async () => {
    const registry = new CommandRegistry(() => true);
    const base = {
      inputSchema: { type: "object" },
    };
    registry.register(
      "demo",
      [
        {
          ...base,
          id: "demo.read",
          title: "Read",
          requiredPermissions: ["yomni.fs.read"],
          run: (_input, execution) => execution.context.workspacePath,
        },
        {
          ...base,
          id: "demo.write",
          title: "Write",
          requiredPermissions: ["yomni.fs.write"],
          run: () => "write",
        },
        {
          ...base,
          id: "demo.aggregate",
          title: "Aggregate",
          requiredPermissions: ["yomni.fs.read"],
          run: (input, execution) =>
            execution.command.execute(
              (input as { write?: boolean }).write ? "demo.write" : "demo.read",
              {},
            ),
        },
      ],
      new AbortController().signal,
    );
    const context = {
      projectId: "a",
      sessionId: "s",
      workspacePath: "/a",
      runId: "ui",
      signal: new AbortController().signal,
    };
    const request = { id: "demo.panel", sessionId: "s", locale: "en" };
    expect(
      await registry.executeBound(
        "demo",
        "demo.aggregate",
        {},
        context,
        request,
        ["demo.aggregate"],
      ),
    ).toBe("/a");
    await expect(
      registry.executeBound(
        "demo",
        "demo.aggregate",
        { write: true },
        context,
        request,
        ["demo.aggregate"],
      ),
    ).rejects.toThrow("exceeds caller permissions");
  });
  it("runs schema-checked commands in a frozen bound scope and prevents cross-owner or unadmitted calls", async () => {
    const registry = new CommandRegistry(() => true);
    const run = vi.fn(async (input, execution) => ({
      input,
      path: execution.context.workspacePath,
      resource: execution.request.resource,
    }));
    const command = {
      id: "demo.read",
      title: "Read",
      requiredPermissions: [],
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
      run,
    };
    const activation = new AbortController();
    const dispose = registry.register("demo", [command], activation.signal);
    const context = {
      projectId: "a",
      sessionId: "s",
      runId: "ui",
      workspacePath: "/a",
      signal: new AbortController().signal,
    };
    const request = {
      id: "demo.panel",
      sessionId: "s",
      locale: "en",
      resource: "file-reference",
    };
    expect(registry.list("a")).toEqual([]);
    await expect(registry.execute("demo.read", "a", "s")).rejects.toThrow();
    expect(
      await registry.executeBound(
        "demo",
        command.id,
        { path: "x" },
        context,
        request,
        [command.id],
      ),
    ).toEqual({ input: { path: "x" }, path: "/a", resource: "file-reference" });
    await expect(
      registry.executeBound("demo", command.id, { path: 1 }, context, request, [
        command.id,
      ]),
    ).rejects.toThrow("Invalid command input");
    await expect(
      registry.executeBound(
        "other",
        command.id,
        { path: "x" },
        context,
        request,
        [command.id],
      ),
    ).rejects.toThrow("Command unavailable");
    await expect(
      registry.executeBound(
        "demo",
        command.id,
        { path: "x" },
        context,
        request,
        [],
      ),
    ).rejects.toThrow("Command unavailable");
    expect(() =>
      registry.register("demo", [command], activation.signal),
    ).toThrow();
    dispose();
    await expect(
      registry.executeBound(
        "demo",
        command.id,
        { path: "x" },
        context,
        request,
        [command.id],
      ),
    ).rejects.toThrow();
  });

  it("cancels a pending callable command and discards a result after the binding is revoked", async () => {
    const registry = new CommandRegistry(() => true);
    let finish!: (result: string) => void;
    let signal!: AbortSignal;
    registry.register(
      "demo",
      [
        {
          id: "demo.slow",
          title: "Slow",
          requiredPermissions: [],
          inputSchema: { type: "object" },
          run: (_input, execution) => {
            signal = execution.context.signal;
            return new Promise((resolve) => {
              finish = resolve;
            });
          },
        },
      ],
      new AbortController().signal,
    );
    const binding = new AbortController();
    const promise = registry.executeBound(
      "demo",
      "demo.slow",
      {},
      {
        sessionId: "s",
        projectId: "a",
        workspacePath: "/a",
        runId: "ui",
        signal: binding.signal,
      },
      { id: "demo.panel", sessionId: "s", locale: "en" },
      ["demo.slow"],
    );
    binding.abort(new Error("Old workspace revoked"));
    await expect(promise).rejects.toThrow("Old workspace revoked");
    expect(signal.aborted).toBe(true);
    finish("old result");
  });

  it("does not let an old disposer delete a replacement entry", () => {
    const registry = new CommandRegistry(() => true);
    const old = registry.register(
      "demo",
      [
        {
          id: "demo.open",
          title: "Old",
          run() {},
          inputSchema: { type: "object" },
          requiredPermissions: [],
          accountMenu: { title: "Open" },
        },
      ],
      new AbortController().signal,
    );
    old();
    registry.register(
      "demo",
      [
        {
          id: "demo.open",
          title: "New",
          run() {},
          inputSchema: { type: "object" },
          requiredPermissions: [],
          accountMenu: { title: "Open" },
        },
      ],
      new AbortController().signal,
    );
    old();
    expect(registry.list("a")[0]?.title).toBe("New");
  });
  it("does not let an old disposer delete a re-registered command object", () => {
    const registry = new CommandRegistry(() => true);
    const command = {
      id: "demo.open",
      title: "Open",
      run() {},
      inputSchema: { type: "object" },
      requiredPermissions: [],
      accountMenu: { title: "Open" },
    };
    const old = registry.register(
      "demo",
      [command],
      new AbortController().signal,
    );
    old();
    registry.register("demo", [command], new AbortController().signal);
    old();
    expect(registry.list("a")).toHaveLength(1);
  });

  it("keeps independent immutable declarations and stable cleanup IDs", async () => {
    const registry = new CommandRegistry(() => true);
    const command = {
      id: "demo.read",
      title: "Read",
      visibility: "private" as "private" | "public",
      readOnly: true,
      requiredPermissions: [] as import("@yomni/contracts").PluginPermission[],
      inputSchema: {
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
      },
      run: () => "original",
    };
    const dispose = registry.register(
      "demo",
      [command],
      new AbortController().signal,
    );
    command.id = "demo.mutated";
    command.visibility = "public";
    command.readOnly = false;
    command.requiredPermissions.push("yomni.fs.write");
    command.inputSchema.properties.value.type = "number";
    command.run = () => "replacement";
    const published = registry.bound("demo", "demo.read");
    expect(Object.isFrozen(published)).toBe(true);
    expect(Object.isFrozen(published.inputSchema)).toBe(true);
    expect(Object.isFrozen(published.requiredPermissions)).toBe(true);
    expect(published.readOnly).toBe(true);
    expect(() => Object.assign(published, { visibility: "public" })).toThrow();
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "ui",
      signal: new AbortController().signal,
    };
    const request = { id: "demo.panel", sessionId: "s", locale: "en" };
    await expect(
      registry.executeBound(
        "other",
        "demo.read",
        { value: "ok" },
        context,
        request,
        ["demo.read"],
      ),
    ).rejects.toThrow("unavailable");
    expect(
      await registry.executeBound(
        "demo",
        "demo.read",
        { value: "ok" },
        context,
        request,
        ["demo.read"],
      ),
    ).toBe("original");
    await expect(
      registry.executeBound(
        "demo",
        "demo.read",
        { value: 1 },
        context,
        request,
        ["demo.read"],
      ),
    ).rejects.toThrow("Invalid command input");
    dispose();
    expect(() => registry.bound("demo", "demo.read")).toThrow();
  });

  it("validates account menu metadata and revokes the entry with its plugin", async () => {
    let enabled = true;
    const registry = new CommandRegistry(() => enabled);
    const execute = vi.fn();
    const metadata = {
      title: "Show pet",
      locales: { "zh-CN": { title: "显示宠物" } },
    };
    const dispose = registry.register(
      "pets",
      [
        {
          id: "pets.show",
          title: "Show pet",
          accountMenu: metadata,
          run: execute,
          inputSchema: { type: "object" },
          requiredPermissions: [],
        },
      ],
      new AbortController().signal,
    );
    expect(registry.list("independent")[0]?.accountMenu).toEqual(metadata);
    const copy = registry.list("independent")[0]!.accountMenu!
      .locales as Record<string, { title: string }>;
    copy["zh-CN"]!.title = "mutated";
    expect(
      registry.list("independent")[0]?.accountMenu?.locales?.["zh-CN"]?.title,
    ).toBe("显示宠物");
    enabled = false;
    expect(registry.list("independent")).toEqual([]);
    await expect(
      registry.execute("pets.show", "independent", ""),
    ).rejects.toThrow();
    enabled = true;
    dispose();
    expect(registry.list("independent")).toEqual([]);
    expect(() =>
      registry.register(
        "pets",
        [
          {
            id: "pets.bad",
            title: "Bad",
            accountMenu: { title: "" },
            run: execute,
            inputSchema: { type: "object" },
            requiredPermissions: [],
          },
        ],
        new AbortController().signal,
      ),
    ).toThrow();
  });
  it("resolves account menu text from any registered plugin without changing its declaration", () => {
    const registry = new CommandRegistry(() => true);
    let active = false;
    registry.register(
      "demo",
      [
        {
          id: "demo.toggle",
          title: "Toggle",
          accountMenu: { title: "Enable" },
          resolveAccountMenu: ({ projectId }) => ({
            title: active ? `Disable ${projectId}` : "Enable",
          }),
          run() {},
          inputSchema: { type: "object" },
          requiredPermissions: [],
        },
      ],
      new AbortController().signal,
    );
    expect(registry.list("work")[0]?.accountMenu?.title).toBe("Enable");
    active = true;
    expect(registry.list("work")[0]?.accountMenu?.title).toBe("Disable work");
    expect(registry.list("other")[0]?.accountMenu?.title).toBe("Disable other");
  });
  it("lists only available commands and removes them on disposal", async () => {
    const execute = vi.fn();
    const registry = new CommandRegistry(
      (owner, projectId) => owner === "demo" && projectId === "enabled",
    );
    const dispose = registry.register(
      "demo",
      [
        {
          id: "demo.open",
          title: "Open",
          keywords: ["launch"],
          run: execute,
          inputSchema: { type: "object" },
          requiredPermissions: [],
          accountMenu: { title: "Open" },
        },
      ],
      new AbortController().signal,
    );
    expect(registry.list("disabled")).toEqual([]);
    expect(registry.list("enabled")).toMatchObject([
      { id: "demo.open", owner: "demo" },
    ]);
    await registry.execute("demo.open", "enabled", "");
    expect(execute).toHaveBeenCalledTimes(1);
    await expect(registry.execute("demo.open", "disabled", "")).rejects.toThrow(
      "Command unavailable",
    );
    dispose();
    expect(registry.list("enabled")).toEqual([]);
  });

  it("rejects commands outside their owner namespace", () => {
    const registry = new CommandRegistry(() => true);
    expect(() =>
      registry.register(
        "demo",
        [
          {
            id: "other.open",
            title: "Open",
            run() {},
            inputSchema: { type: "object" },
            requiredPermissions: [],
            accountMenu: { title: "Open" },
          },
        ],
        new AbortController().signal,
      ),
    ).toThrow("Invalid plugin command");
    expect(() =>
      registry.register(
        "yomni.host",
        [
          {
            id: "yomni.host.projects.list",
            title: "Forged",
            run() {},
            inputSchema: { type: "object" },
            requiredPermissions: [],
            accountMenu: { title: "Open" },
          },
        ],
        new AbortController().signal,
      ),
    ).toThrow("Host command namespace is reserved");
  });
});
