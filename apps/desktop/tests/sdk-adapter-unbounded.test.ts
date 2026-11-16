import { expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginContext, ServiceHandle } from "@yomni/contracts/plugin";
import { SKILL_SOURCE_CONTRACT } from "@yomni/contracts/skills";
import { TOOL_GUARDS_CONTRACT } from "@yomni/contracts/tool-provider";
import { createSkillSource } from "../../../packages/plugin-sdk/src/skill-source";
import { createDirectorySkillResources } from "../../../packages/plugin-sdk/src/skill-source-resources";
import { createToolHookProviders } from "../../../packages/plugin-sdk/src/tool-hook-provider";
import { editedMessageContent } from "../../../packages/plugin-sdk/src/conversation-content";
import { LinkPreviewClient } from "../../../packages/plugin-sdk/src/link-preview";
import { ModelAccountsClient } from "../../../packages/plugin-sdk/src/model-accounts";
import { ModelProfilesClient } from "../../../packages/plugin-sdk/src/model-profiles";

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("keeps SDK callbacks alive past former defaults, accepts all declared hooks, and honors an explicit caller deadline", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  let read = gate<string>();
  let entered = 0;
  let consumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.skills",
      name: "Skills",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.storage.read"],
      contributions: ["services"],
      declarations: {},
      provides: { "example.skills.source": SKILL_SOURCE_CONTRACT },
    }),
    load: async () => ({
      activate: async (host) => ({
        services: {
          "example.skills.source": createSkillSource(
            host,
            [
              {
                id: "example.skills.manual",
                invocationId: "manual",
                name: "Manual",
                description: "Manual",
                read: async () => {
                  entered++;
                  return read.promise;
                },
              },
            ],
            "1",
          ),
        },
      }),
    }),
  });
  const permission = {
    id: "yomni.tools.intercept",
    title: "Intercept tools",
    description: "Inspect tool execution",
    scope: "global" as const,
  };
  runtime.add({
    manifest: parsePluginManifest({
      id: "yomni.tools",
      name: "Hooks",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: [permission.id],
      contributions: ["services", "permissions"],
      declarations: { provides: { permissions: [permission] } },
      provides: { "yomni.tools.tool-guards": TOOL_GUARDS_CONTRACT },
    }),
    load: async () => ({
      activate: async (host) => ({
        permissions: [permission],
        services: createToolHookProviders(
          host,
          Array.from({ length: 70 }, (_, index) => ({
            id: `hook-${index}`,
            order: index * 10000,
            guard: async () => true,
          })),
        ),
      }),
    }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.reader",
      name: "Reader",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.storage.read", permission.id],
      declarations: {},
      consumes: {
        source: { ...SKILL_SOURCE_CONTRACT, autoBind: true },
        hooks: { ...TOOL_GUARDS_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
      },
    }),
  });
  let pending: Promise<unknown> | undefined;
  try {
    await runtime.reconcile(
      new Set(["example.skills", "yomni.tools", "example.reader"]),
    );
    expect(
      runtime
        .list()
        .filter((row) => row.state !== "active")
        .map((row) => row.error),
    ).toEqual([]);
    const hooks = (await consumer.services!.hooks!.call("catalog", {})) as {
      hooks: unknown[];
    };
    expect(hooks.hooks).toHaveLength(70);
    let settled = false;
    vi.useFakeTimers();
    pending = consumer.services!.source!.call("read", {
      id: "example.skills.manual",
      revision: "1",
    });
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.waitFor(() => expect(entered).toBe(1));
    await vi.advanceTimersByTimeAsync(61000);
    expect(settled).toBe(false);
    read.resolve("Full instructions");
    expect(await pending).toBe("Full instructions");
    read = gate<string>();
    pending = consumer.services!.source!.call(
      "read",
      { id: "example.skills.manual", revision: "1" },
      { timeoutMs: 10 },
    );
    const rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(11);
    await rejected;
    read.resolve("Late instructions");
  } finally {
    read.resolve("Cleanup");
    await pending?.catch(() => {});
    vi.useRealTimers();
    await runtime.close();
  }
});

it("lists complete nested skill resources and retains large compiled evidence during editing", async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-resource-directory-"));
  try {
    await mkdir(join(root, "a/b/c"), { recursive: true });
    await Promise.all(
      Array.from({ length: 130 }, (_, index) =>
        writeFile(join(root, `file-${index}.txt`), "resource"),
      ),
    );
    await writeFile(join(root, "a/b/c/deep.txt"), "Deep resource");
    const resources = createDirectorySkillResources(root);
    const tree = await resources.resources();
    expect(tree.entries).toHaveLength(134);
    expect(tree.entries).toContainEqual({
      path: "a/b/c/deep.txt",
      kind: "file",
    });
    expect(tree.truncated).not.toBe(true);
    expect((await resources.resource("a/b/c/deep.txt", 0)).content).toBe(
      "Deep resource",
    );
    const evidence = "x".repeat(150000);
    expect(
      editedMessageContent(
        {
          role: "user",
          contextMode: "compiled",
          contextInput: "Original",
          content: `Original\n\n${evidence}`,
        },
        "Edited",
      ),
    ).toEqual({
      content: `Edited\n\n${evidence}`,
      contextInput: "Edited",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("typed clients forward optional caller deadlines without adding or replacing one", async () => {
  const call = vi.fn(
    async (
      _method: string,
      _input: unknown,
      _scope?: import("@yomni/contracts/plugin").ServiceCallScope,
    ) => ({}),
  );
  const handle = { call } as unknown as ServiceHandle;
  const profiles = new ModelProfilesClient({
    profiles: handle,
    operations: handle,
    catalog: handle,
    selection: handle,
    endpoints: handle,
  });
  const accounts = new ModelAccountsClient({
    catalog: handle,
    operations: handle,
    login: handle,
  });
  for (const timeoutMs of [undefined, 0, 2 ** 32]) {
    const scope = timeoutMs === undefined ? undefined : { timeoutMs };
    await new LinkPreviewClient(handle, scope).get("https://example.com");
    expect(call.mock.calls.at(-1)?.[2]).toEqual(scope);
    await profiles.catalog.refresh(scope);
    expect(call.mock.calls.at(-1)?.[2]).toEqual(scope);
    await accounts.refresh("account", scope);
    expect(call.mock.calls.at(-1)?.[2]).toEqual(scope);
  }
});
