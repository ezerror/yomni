import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import type {
  PluginContext,
  PluginService,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import {
  ComposerClient,
  COMPOSER_DRAFTS_CONTRACT,
} from "@yomni/plugin-sdk/composer-drafts";
import {
  UI_FRAMES_CONTRACT,
  type PluginUiFrameSnapshot,
} from "@yomni/contracts/ui-frames";
import type { NativeComposerDraftBinding } from "@yomni/contracts";
const require = createRequire(import.meta.url),
  cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const sessionId = "22222222-2222-4222-8222-222222222222",
  runId = "33333333-3333-4333-8333-333333333333";
async function fixture(projectId?: string) {
  const root = await mkdtemp(join(tmpdir(), "composer-plugin-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const binding: NativeComposerDraftBinding = {
    surfaceId: "frame",
    projectId: projectId ?? "navigation",
    workbenchId: "example.canvas",
    workspaceKey: "canvas",
    draftId: "11111111-1111-4111-8111-111111111111",
    revision: 2,
    reference: {
      providerId: "example.canvas.context",
      resourceId: "draft",
      title: "Draft",
    },
  };
  let frame = {
    owner: "example.canvas",
    scope: projectId ? { projectId } : {},
    request: { id: "example.canvas", sessionId: "", locale: "en" },
    visible: true,
    bindings: { [binding.draftId]: binding },
    descriptor: {
      id: "example.canvas",
      owner: "example.canvas",
      slot: "yomni.ui.workbench",
      conversationView: {
        nativeComposer: true,
        nativeRequests: true,
        placement: "workbench",
        draftCommitAction: "attachDraft",
      },
    },
    view: {
      title: "Canvas",
      children: [],
      conversationView: {
        workspaceKey: "canvas",
        composerDrafts: [
          { id: binding.draftId, revision: 2, reference: binding.reference },
        ],
      },
    },
  } as unknown as PluginUiFrameSnapshot;
  let conversation: unknown = null;
  const started = vi.fn(async (raw: unknown) => {
    const input = (raw as { args: Record<string, unknown>[] }).args[0]!;
    conversation = {
      id: sessionId,
      ...(projectId ? { projectId } : {}),
      run: { runId, startMessageId: "message" },
      messages: [
        { id: "message", role: "user", contextMode: input.contextMode },
      ],
    };
    return { runId };
  });
  const action = vi.fn(async () => frame.view);
  const serviceSource = (
    id: string,
    permissions: string[],
    services: Record<string, PluginService>,
  ) => ({
    manifest: parsePluginManifest({
      id,
      name: id,
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions,
      contributions: ["permissions", "services"],
      provides: Object.fromEntries(
        Object.entries(services).map(([id, service]) => [
          id,
          {
            contract: service.contract,
            apiVersion: service.apiVersion,
            transport: "clone",
          },
        ]),
      ),
      declarations: {
        provides: {
          permissions: permissions.map((permission) => ({
            id: permission,
            title: permission,
            description: permission,
            scope: "global",
          })),
        },
      },
    }),
    load: async () => ({
      activate: async () => ({
        permissions: permissions.map((id) => ({
          id,
          title: id,
          description: id,
          scope: "global",
        })) as PluginPermissionDefinition[],
        services,
      }),
    }),
  });
  const sources = [
    serviceSource(
      "yomni.ui-frames",
      ["yomni.ui-frames.read", "yomni.ui-frames.write"],
      {
        "yomni.ui-frames.views": {
          ...UI_FRAMES_CONTRACT,
          methods: {
            snapshot: {
              requiredPermissions: ["yomni.ui-frames.read"],
              call: async () => structuredClone(frame),
            },
            action: {
              requiredPermissions: ["yomni.ui-frames.write"],
              call: action,
            },
          },
        },
      },
    ),
    serviceSource("yomni.runs", ["yomni.runs.execute"], {
      "yomni.runs.commands": {
        contract: "yomni.runs.commands",
        apiVersion: 1,
        methods: {
          start: { requiredPermissions: ["yomni.runs.execute"], call: started },
        },
      },
    }),
    serviceSource(
      "yomni.conversation-workflow",
      ["yomni.conversation-workflow.read"],
      {
        "yomni.conversation-workflow.query": {
          contract: "yomni.conversations.workflow.query",
          apiVersion: 1,
          methods: {
            get: {
              requiredPermissions: ["yomni.conversation-workflow.read"],
              call: async () => conversation,
            },
          },
        },
      },
    ),
    {
      manifest: parsePluginManifest({
        id: "example.canvas",
        name: "Canvas context",
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        permissions: ["yomni.composer.read", "yomni.composer.write"],
        contributions: ["services"],
        provides: {
          "example.canvas.source": {
            contract: "yomni.composer.source",
            apiVersion: 1,
            transport: "clone",
          },
        },
        declarations: {},
      }),
      load: async () => ({
        activate: async () => ({
          services: {
            "example.canvas.source": {
              contract: "yomni.composer.source",
              apiVersion: 1,
              transport: "clone",
              methods: {
                catalog: {
                  requiredPermissions: ["yomni.composer.read"],
                  call: async () => ({
                    revision: "1",
                    definitions: [
                      {
                        id: "example.canvas.context",
                        title: "Canvas draft",
                        kind: "mentionProvider",
                        requiredPermissions: [],
                      },
                    ],
                  }),
                },
                call: {
                  requiredPermissions: ["yomni.composer.write"],
                  call: async () => ({ text: "draft", truncated: false }),
                },
              },
            },
          },
        }),
      }),
    },
  ];
  let runtime!: PluginRuntime;
  async function open() {
    runtime = new PluginRuntime(
      [],
      () => true,
      async (id) => join(root, id),
    );
    for (const source of sources) runtime.add(source);
    const directory = fileURLToPath(new URL("..", import.meta.url));
    runtime.add({
      manifest: readPluginManifest(directory),
      resourcePath: directory,
      load: async () => {
        const entry = require.resolve(join(directory, "dist/index.cjs"));
        delete require.cache[entry];
        return require(entry);
      },
    });
    let context!: PluginContext;
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.frontend",
        name: "Frontend",
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        permissions: ["yomni.composer.read", "yomni.composer.write"],
        declarations: {},
        consumes: { drafts: { ...COMPOSER_DRAFTS_CONTRACT, autoBind: true } },
      }),
      load: async () => ({
        activate: async (host) => {
          context = host;
        },
      }),
    });
    await runtime.reconcile(
      new Set([
        ...sources.map((source) => source.manifest.id),
        "yomni.composer",
        "example.frontend",
      ]),
    );
    expect(
      runtime
        .list()
        .map((row) => [row.manifest.id, row.state, row.error])
        .filter(([, state]) => state !== "active"),
    ).toEqual([]);
    return new ComposerClient(context.services!.drafts!);
  }
  const client = await open();
  cleanups.push(() => runtime.close());
  return {
    root,
    binding,
    client,
    started,
    action,
    setConversation: (value: unknown) => {
      conversation = value;
    },
    setFrame: (value: PluginUiFrameSnapshot) => (frame = value),
    frame,
    reopen: async () => {
      await runtime.close();
      return open();
    },
  };
}
it("starts one projectless compiled draft, persists its exact receipt and commits through the existing frame action", async () => {
  const f = await fixture();
  const receipt = await f.client.start({
    binding: f.binding,
    input: {
      sessionId: sessionId as never,
      content: "compiled evidence",
      contextMode: "compiled",
      contextInput: "question",
      selection: {
        profileId: "model",
        model: "model",
        reasoningEffort: "default",
      },
    },
  });
  expect(receipt).toEqual({ sessionId, runId, messageId: "message" });
  const input = (
    f.started.mock.calls[0]![0] as { args: Record<string, unknown>[] }
  ).args[0]!;
  expect(input).not.toHaveProperty("projectId");
  expect(await f.client.lookup({ binding: f.binding })).toEqual({
    revision: 2,
    receipt,
  });
  expect(
    await f.client.commit({
      binding: f.binding,
      started: { sessionId, runId },
    }),
  ).toEqual(receipt);
  expect(f.action).toHaveBeenCalledWith(
    {
      id: "frame",
      action: {
        id: "attachDraft",
        value: JSON.stringify({
          canvasId: "canvas",
          draftId: f.binding.draftId,
          revision: 2,
          sessionId,
          messageId: "message",
        }),
      },
    },
    expect.anything(),
  );
  const reopened = await f.reopen();
  expect(await reopened.lookup({ binding: f.binding })).toEqual({
    revision: 2,
    receipt,
  });
  await expect(
    reopened.start({
      binding: f.binding,
      input: {
        sessionId: sessionId as never,
        content: "again",
        contextMode: "compiled",
        selection: {
          profileId: "model",
          model: "model",
          reasoningEffort: "default",
        },
      },
    }),
  ).rejects.toThrow("already claimed");
  expect(f.started).toHaveBeenCalledOnce();
});
it("keeps the actual frame project scope and rejects an edited draft before model execution", async () => {
  const f = await fixture("project");
  f.setFrame({
    ...f.frame,
    view: {
      ...f.frame.view,
      conversationView: {
        ...f.frame.view.conversationView!,
        composerDrafts: [],
      },
    },
  });
  await expect(
    f.client.start({
      binding: f.binding,
      input: {
        sessionId: sessionId as never,
        content: "compiled",
        contextMode: "compiled",
        selection: {
          profileId: "model",
          model: "model",
          reasoningEffort: "default",
        },
      },
    }),
  ).rejects.toThrow("draft sources changed");
  expect(f.started).not.toHaveBeenCalled();
  await expect(f.client.lookup({ binding: f.binding })).rejects.toThrow(
    "draft sources changed",
  );
});

it("verifies standard request receipts using workflow-owned run and user-message state without requiring a compiled draft", async () => {
  for (const projectId of [undefined, "project"]) {
    const f = await fixture(projectId);
    f.setConversation({
      id: sessionId,
      ...(projectId ? { projectId } : {}),
      run: { runId, startMessageId: "question" },
      messages: [
        { id: "question", role: "user", content: "A standard question" },
      ],
    });
    const client = f.client.withScope(projectId ? { projectId } : {});
    expect(
      await client.requestReceipt({ started: { sessionId, runId } }),
    ).toEqual({ sessionId, runId, messageId: "question" });
    expect(f.started).not.toHaveBeenCalled();
    expect(f.action).not.toHaveBeenCalled();
  }
});
