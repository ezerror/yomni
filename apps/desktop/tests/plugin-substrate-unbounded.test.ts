import { expect, it, vi } from "vitest";
import { parsePluginManifest } from "@yomni/plugin-host";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { ProviderRegistry } from "../../../packages/plugin-host/src/provider-registry";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import { SlotRegistry } from "../../../packages/plugin-host/src/slots/slot-registry";
import { SlotInstanceService } from "../../../packages/plugin-host/src/slots/slot-instance-service";
import { InteractionService } from "../../../packages/plugin-host/src/interactions/interaction-service";

const context = () => ({
  sessionId: "session",
  runId: "operation",
  signal: new AbortController().signal,
});
it("accepts large manifests while retaining declared configuration bounds", () => {
  const commands = Array.from({ length: 50 }, (_, i) => ({
    id: `example.large.c${i}`,
    title: `Command ${i}`,
    requiredPermissions: [],
    inputSchema: { type: "object" },
  }));
  const config = Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => [
      `field${i}`,
      { type: "string", title: `Field ${i}`, default: "x".repeat(5000) },
    ]),
  );
  const input = {
    apiVersion: 1,
    id: "example.large",
    name: "Large package",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    config,
    declarations: { provides: { commands } },
    frontends: Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        `panel${i}`,
        { root: `dist/panel${i}`, entry: "index.html" },
      ]),
    ),
    promptSections: Array.from({ length: 40 }, (_, i) => ({
      id: `guidance${i}`,
      description: `Guidance ${i}`,
      mode: "static",
      text: "x".repeat(5000),
    })),
  };
  const manifest = parsePluginManifest(input);
  expect(manifest.declarations?.provides?.commands).toHaveLength(50);
  expect(Object.keys(manifest.config!)).toHaveLength(60);
  expect(manifest.promptSections).toHaveLength(40);
  expect(() =>
    parsePluginManifest({
      ...input,
      config: {
        limited: {
          type: "string",
          title: "Limited",
          default: "long",
          maxLength: 2,
        },
      },
    }),
  ).toThrow();
});
it("registers complete provider, kind and slot catalogs and keeps more than 64 live mounts", async () => {
  const commands = new CommandRegistry(() => true);
  const signal = new AbortController().signal;
  commands.register(
    "demo",
    Array.from({ length: 50 }, (_, i) => ({
      id: `demo.c${i}`,
      title: "Command",
      visibility: "public",
      requiredPermissions: [],
      inputSchema: { type: "object" },
      run: async () => "done",
    })),
    signal,
  );
  const providers = new ProviderRegistry(
    commands,
    () => true,
    () => true,
  );
  const removeProviders = providers.register(
    "demo",
    Array.from({ length: 50 }, (_, i) => ({
      id: `demo.cap${i}`,
      version: 1,
      title: "Capability",
      inputSchema: { type: "object" },
    })),
    Array.from({ length: 50 }, (_, i) => ({
      id: `demo.provider${i}`,
      capability: `demo.cap${i}`,
      version: 1,
      title: "Provider",
      command: `demo.c${i}`,
    })),
    signal,
  );
  const slots = new SlotRegistry(() => true);
  const kindSchema = {
    type: "object",
    properties: {},
    additionalProperties: false,
  };
  const removeSlots = slots.register(
    "demo",
    Array.from({ length: 40 }, (_, i) => ({
      id: `demo.kind${i}`,
      version: 1,
      mode: "data",
      contextSchema: kindSchema,
      contentSchema: kindSchema,
    })),
    Array.from({ length: 40 }, (_, i) => ({
      id: `demo.slot${i}`,
      version: 1,
      kind: { id: "demo.kind0", version: 1 },
    })),
    Array.from({ length: 120 }, (_, i) => ({
      id: `demo.item${i}`,
      target: { slot: "demo.slot0", version: 1 },
      content: {},
    })),
  );
  const lifetime = new AbortController();
  const source = {
    key: "source",
    owner: "demo",
    context: { ...context(), signal: lifetime.signal },
    request: { id: "demo.panel", sessionId: "session", locale: "en" },
  };
  const instances = new SlotInstanceService(slots, commands);
  const mounts = await Promise.all(
    Array.from({ length: 70 }, () =>
      instances.call(
        source,
        { operation: "mount", slot: "demo.slot0", context: {} },
        async () => "",
      ),
    ),
  );
  expect(mounts).toHaveLength(70);
  expect(slots.resolve("demo", "demo.slot0", {}, "").matches).toHaveLength(120);
  lifetime.abort();
  removeSlots();
  removeProviders();
});
it("runs 48 UI commands with large data and no implicit deadline while preserving cancellation", async () => {
  vi.useFakeTimers();
  try {
    const lifetime = new AbortController();
    const callbacks: (() => void)[] = [];
    const registry = new UiRegistry(
      () => true,
      async (_owner, _id, input) => {
        await new Promise<void>((resolve) => {
          callbacks.push(resolve);
        });
        return input;
      },
    );
    registry.register(
      "demo",
      {
        id: "demo.panel",
        slot: "yomni.conversation.before-composer",
        requiredPermissions: [],
        commands: ["demo.echo"],
        render: async () => ({ title: "Panel", children: [] }),
      },
      lifetime.signal,
    );
    const request = { id: "demo.panel", sessionId: "session", locale: "en" };
    let settled = false;
    const pending = Promise.all(
      Array.from({ length: 48 }, () =>
        registry.command(request, context(), "demo.echo", {
          text: "x".repeat(100000),
        }),
      ),
    ).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(200000);
    expect(settled).toBe(false);
    expect(callbacks).toHaveLength(48);
    for (const finish of callbacks) finish();
    expect(await pending).toHaveLength(48);
    const cancelled = registry.command(request, context(), "demo.echo", {});
    lifetime.abort(new Error("closed"));
    await expect(cancelled).rejects.toThrow("closed");
    callbacks.at(-1)!();
  } finally {
    vi.useRealTimers();
  }
});
it("queues all requested messages and dialogs and releases them with the actual source", async () => {
  const lifetime = new AbortController();
  const source = {
    id: "demo",
    owner: "demo",
    label: "Demo",
    signal: lifetime.signal,
    visible: () => true,
  };
  const interactions = new InteractionService(() => {});
  for (let i = 0; i < 60; i++)
    interactions.show(source, "message", { text: `Message ${i}` });
  const dialogs = Array.from({ length: 12 }, () =>
    interactions.dialog(source, "confirm", { title: "Confirm" }),
  );
  expect(
    interactions.list().filter((item) => item.kind === "message"),
  ).toHaveLength(60);
  lifetime.abort();
  expect(await Promise.all(dialogs)).toEqual(Array(12).fill(null));
  expect(interactions.list()).toEqual([]);
});
