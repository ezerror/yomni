import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@anypal/plugin-host";
import type { PluginContext, PluginService } from "@anypal/contracts/plugin";
import type {
  PageAnnotationCapture,
  WebPageCommand,
  ToolContext,
} from "@anypal/contracts";
import {
  BrowserAnnotationsClient,
  BROWSER_ANNOTATIONS_CONTRACT,
} from "@anypal/plugin-sdk/browser-annotations";
import {
  AttachmentClient,
  ATTACHMENT_CATALOG_CONTRACT,
} from "@anypal/plugin-sdk/attachments";
import { COMPOSER_ATTACHMENT_DRAFT_TOPIC } from "@anypal/contracts/composer-attachments";
import { builtSource } from "../../../tools/test-fixtures/run-owner";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "browser-annotations-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const sessionId = randomUUID(),
    pageId = randomUUID(),
    token = randomUUID();
  const annotation = {
    id: randomUUID(),
    token,
    number: 1,
    mode: "element" as const,
    url: "https://example.test/page",
    title: "Example",
    text: "Page text",
    selector: "#example",
    bounds: { x: 2, y: 3, width: 20, height: 30 },
    comment: "Change the heading",
  };
  const capture: PageAnnotationCapture = {
    pageId,
    annotation,
    image: Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jOeoAAAAASUVORK5CYII=",
        "base64",
      ),
    ),
  };
  let accepted = true,
    current = true;
  const operations: WebPageCommand[] = [],
    deliveries: {
      input: any;
      caller: string;
      projectId?: string;
      sessionId?: string;
    }[] = [];
  const runtime = new PluginRuntime(
    [
      {
        context: () => ({
          webPages: {
            execute: async (command: WebPageCommand, context: ToolContext) => {
              expect(context.projectId).toBeUndefined();
              expect(context.sessionId).toBe(sessionId);
              operations.push(command);
              if (command.type === "annotation-capture") return capture;
              if (command.type === "annotation-validate" && !current)
                throw new Error("Browser annotation expired");
              return { changed: true };
            },
          },
        }),
      },
    ],
    () => true,
    async (id) => join(root, id),
  );
  cleanups.push(() => runtime.close());
  function source(
    id: string,
    permissions: string[],
    services: Record<string, PluginService>,
  ): PluginSource {
    const definitions = permissions
      .filter((p) => p.startsWith(id + "."))
      .map((id) => ({
        id,
        title: id,
        description: id,
        scope: "global" as const,
      }));
    return {
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        permissions,
        provides: Object.fromEntries(
          Object.entries(services).map(([id, service]) => [
            id,
            { contract: service.contract, apiVersion: service.apiVersion },
          ]),
        ),
        declarations: { provides: { permissions: definitions } },
      }),
      load: async () => ({
        activate: async () => ({ permissions: definitions, services }),
      }),
    };
  }
  runtime.add(
    source("pal.platform-electron", [], {
      "pal.platform-electron.window-delivery": {
        contract: "pal.platform.window-delivery",
        apiVersion: 1,
        methods: {
          deliver: {
            requiredPermissions: [],
            call: async (input, context) => {
              deliveries.push({
                input,
                caller: context.caller,
                ...(context.projectId ? { projectId: context.projectId } : {}),
                ...(context.sessionId ? { sessionId: context.sessionId } : {}),
              });
              return { accepted };
            },
          },
        },
      },
    }),
  );
  for (const [id, contract, permissions] of [
    [
      "pal.ui-frames",
      "pal.platform.ui-frames",
      ["pal.ui-frames.read", "pal.ui-frames.write"],
    ],
    ["pal.runs", "pal.runs.commands", ["pal.runs.execute"]],
    [
      "pal.conversation-workflow",
      "pal.conversations.workflow.query",
      ["pal.conversation-workflow.read"],
    ],
  ] as const)
    runtime.add(
      source(id, [...permissions], {
        [id + ".fixture"]: {
          contract,
          apiVersion: 1,
          methods: {
            snapshot: { requiredPermissions: [], call: async () => ({}) },
          },
        },
      }),
    );
  for (const name of ["content", "composer", "browser"])
    runtime.add(await builtSource(name));
  let host!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.annotation-ui",
      name: "Annotation UI",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: [
        "pal.browser.control",
        "pal.fs.read",
        "pal.fs.write",
        "pal.composer.write",
      ],
      consumes: {
        annotations: { ...BROWSER_ANNOTATIONS_CONTRACT, autoBind: true },
        catalog: { ...ATTACHMENT_CATALOG_CONTRACT, autoBind: true },
      },
      declarations: {},
    }),
    load: async () => ({
      activate: async (context) => {
        host = context;
        return {};
      },
    }),
  });
  const enabled = new Set(runtime.list().map((row) => row.manifest.id));
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((row) => row.state !== "active")
      .map((row) => [row.manifest.id, row.error]),
  ).toEqual([]);
  return {
    runtime,
    enabled,
    sessionId,
    pageId,
    token,
    annotation,
    operations,
    deliveries,
    client: new BrowserAnnotationsClient(host.services!.annotations!, {
      sessionId,
    }),
    catalog: new AttachmentClient({ catalog: host.services!.catalog! }),
    accept(value: boolean) {
      accepted = value;
    },
    current(value: boolean) {
      current = value;
    },
  };
}
it("uses the actual Browser, Content and Composer owners to add and remove a projectless browser comment", async () => {
  const f = await fixture();
  const attachment = await f.client.submit({
    instanceId: f.pageId,
    token: f.token,
    comment: f.annotation.comment,
  });
  expect(attachment.name).toBe("browser-comment-1.png");
  expect(attachment.browserAnnotation).toMatchObject({
    id: f.annotation.id,
    pageId: f.pageId,
    context: expect.stringContaining(
      "<browser-annotation>\nComment 1: Change the heading",
    ),
  });
  expect(await f.catalog.get(attachment.id)).toMatchObject({
    id: attachment.id,
  });
  expect(f.deliveries[0]).toMatchObject({
    caller: "pal.composer",
    sessionId: f.sessionId,
    input: {
      topic: COMPOSER_ATTACHMENT_DRAFT_TOPIC,
      payload: { sessionId: f.sessionId, attachment: { id: attachment.id } },
    },
  });
  expect(f.deliveries[0]!.input.payload.attachment).not.toHaveProperty("path");
  expect(f.deliveries[0]).not.toHaveProperty("projectId");
  await f.client.remove({ instanceId: f.pageId, id: f.annotation.id });
  expect(f.deliveries[1]!.input.payload).toEqual({
    sessionId: f.sessionId,
    removeAnnotationId: f.annotation.id,
  });
  expect(f.operations.at(-1)).toMatchObject({
    type: "annotation-remove",
    id: f.annotation.id,
  });
});
it("rolls back a saved attachment and reopens the selection when the composer refuses delivery", async () => {
  const f = await fixture();
  f.accept(false);
  await expect(
    f.client.submit({ token: f.token, comment: f.annotation.comment }),
  ).rejects.toThrow("draft could not be updated");
  const id = f.deliveries[0]!.input.payload.attachment.id;
  await expect(f.catalog.get(id)).rejects.toThrow();
  expect(f.operations.at(-1)).toMatchObject({
    type: "annotation-edit",
    id: f.annotation.id,
  });
});
it("rechecks the captured page after upload and keeps browsing active when Composer is disabled", async () => {
  const f = await fixture();
  f.current(false);
  await expect(
    f.client.submit({ token: f.token, comment: f.annotation.comment }),
  ).rejects.toThrow("expired");
  expect(f.deliveries).toEqual([]);
  const enabled = new Set(f.enabled);
  enabled.delete("pal.composer");
  await f.runtime.reconcile(enabled);
  expect(
    f.runtime.list().find((row) => row.manifest.id === "pal.browser")?.state,
  ).toBe("active");
});
