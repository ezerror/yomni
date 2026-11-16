import { it, expect } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  ResourceContentClient,
  RESOURCE_CONTENT_READ_CONTRACT,
  RESOURCE_CONTENT_WRITE_CONTRACT,
  RESOURCE_CONTENT_PRESENTATION_CONTRACT,
} from "@yomni/plugin-sdk/resource-content";
import { builtOwnerSource } from "../../../tools/test-fixtures/agent-tools-runtime";

it("persists independent generated versions and attachment bytes through ordinary projectless service handles and restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "content-resources-"));
  let runtime: PluginRuntime | undefined;
  const conversation = {
    id: "conversation",
    projectId: undefined,
    messages: [] as unknown[],
    pendingInputs: [],
  };
  async function open() {
    runtime = new PluginRuntime(
      [],
      () => true,
      async (id) => join(root, id),
    );
    runtime.add(builtOwnerSource("content"));
    const permissions = [
      {
        id: "yomni.conversation-workflow.read",
        title: "Read workflow",
        description: "Read test conversation",
        scope: "global" as const,
      },
    ];
    runtime.add({
      manifest: parsePluginManifest({
        id: "yomni.conversation-workflow",
        name: "Workflow protocol fixture",
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: permissions.map((item) => item.id),
        declarations: { provides: { permissions } },
        provides: {
          "yomni.conversation-workflow.query": {
            contract: "yomni.conversations.workflow.query",
            apiVersion: 1,
          },
        },
      }),
      load: async () => ({
        activate: async () => ({
          permissions,
          services: {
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
        }),
      }),
    });
    const contexts = new Map<string, PluginContext>();
    for (const id of ["test.generator", "test.presentation"]) {
      runtime.add({
        manifest: parsePluginManifest({
          id,
          name: id,
          version: "1",
          apiVersion: 1,
          main: "test",
          permissions: ["yomni.fs.read", "yomni.fs.write"],
          declarations: {},
          consumes: {
            read: { ...RESOURCE_CONTENT_READ_CONTRACT, autoBind: true },
            write: { ...RESOURCE_CONTENT_WRITE_CONTRACT, autoBind: true },
            presentation: {
              ...RESOURCE_CONTENT_PRESENTATION_CONTRACT,
              autoBind: true,
            },
            uploads: {
              contract: "yomni.attachments.uploads",
              apiVersion: 1,
              autoBind: true,
            },
          },
        }),
        load: async () => ({
          activate: async (host) => {
            contexts.set(id, host);
            return {};
          },
        }),
      });
    }
    await runtime.reconcile(
      new Set([
        "yomni.content",
        "yomni.conversation-workflow",
        "test.generator",
        "test.presentation",
      ]),
    );
    expect(
      runtime
        .list()
        .filter((item) => item.state !== "active")
        .map((item) => item.error),
    ).toEqual([]);
    const handles = contexts.get("test.generator")!.services!,
      viewer = contexts.get("test.presentation")!.services!;
    return {
      client: new ResourceContentClient(
        { read: handles.read!, write: handles.write! },
        { sessionId: "conversation" },
      ),
      viewer: new ResourceContentClient(
        { presentation: viewer.presentation! },
        { sessionId: "conversation" },
      ),
      uploads: handles.uploads!,
    };
  }
  try {
    let f = await open();
    await f.client.prepare();
    const input = {
      name: "result.txt",
      mimeType: "text/plain",
      data: Buffer.from("first").toString("base64"),
    };
    const [first, second] = await Promise.all([
      f.client.save(input),
      f.client.save({
        ...input,
        data: Buffer.from("second").toString("base64"),
      }),
    ]);
    expect(first.path).not.toBe(second.path);
    expect(first.path.startsWith(join(root, "yomni.content", "resources"))).toBe(
      true,
    );
    expect(
      Buffer.from((await f.client.read(first.path)).bytes).toString(),
    ).toBe("first");
    expect(
      Buffer.from((await f.viewer.presentation(second.path))!.bytes).toString(),
    ).toBe("second");
    const uploaded = (await f.uploads.call("upload", {
      name: "note.txt",
      bytes: new TextEncoder().encode("attachment"),
    })) as { id: string };
    conversation.messages = [{ role: "user", attachments: [uploaded] }];
    expect(
      Buffer.from(
        (await f.client.read(`attachment:${uploaded.id}`)).bytes,
      ).toString(),
    ).toBe("attachment");
    await runtime!.close();
    f = await open();
    expect(
      Buffer.from((await f.client.read(first.path)).bytes).toString(),
    ).toBe("first");
    await f.client.remove(first.path);
    await expect(readFile(first.path)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(
      Buffer.from((await f.client.read(second.path)).bytes).toString(),
    ).toBe("second");
  } finally {
    await runtime?.close();
    await rm(root, { recursive: true, force: true });
  }
});
