import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, expect, test } from "vitest";
import type { PluginSource } from "@yomni/plugin-host";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import {
  ATTACHMENT_DOCUMENT_CAPABILITY,
  type Attachment,
  type ToolContext,
} from "@yomni/contracts";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { registerAttachmentCapabilities } from "../src/main/plugins/commands/attachment-capabilities";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import {
  attachmentOwnerSource,
  connectAttachmentClient,
} from "./fixtures/attachment-owner";
import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import type { PluginService } from "../src/main/plugins/plugin-service";
import { makeDocx, makePdf } from "./attachment-files";
import { builtPlugin } from "./built-plugin";

const pluginRoot = fileURLToPath(
  new URL("../../../plugins/filesystem", import.meta.url),
);
const voiceRoot = fileURLToPath(
  new URL("../../../plugins/voice-input", import.meta.url),
);
const xlsx = createRequire(join(pluginRoot, "package.json"))("xlsx");
let source: PluginSource;
let pdfSource: PluginSource;
let voiceSource: PluginSource;
let extensionsSource: PluginSource;
const cleanup: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  // Always build this checkout's sources, rather than loading a locked artifact
  // which may not yet contain the new public provider contribution.
  source = await localPluginSource(pluginRoot);
  pdfSource = (await builtPlugin("yomni.pdf-text")).source;
  voiceSource = await localPluginSource(voiceRoot);
  extensionsSource = await localPluginSource(
    fileURLToPath(new URL("../../../plugins/extensions", import.meta.url)),
  );
}, 60_000);

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function workbook(rows: (string | number)[][], secondSheet = true): Buffer {
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(rows), "Sales");
  if (secondSheet)
    xlsx.utils.book_append_sheet(
      book,
      xlsx.utils.aoa_to_sheet([["Region", "West"]]),
      "Regions",
    );
  return xlsx.write(book, {
    type: "buffer",
    bookType: "xlsx",
    compression: false,
  });
}

function resourceGate() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    release,
    async wait() {
      enter();
      await ready;
    },
  };
}

async function harness(plugin = source) {
  const root = await mkdtemp(join(tmpdir(), "yomni-attachment-reader-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  let attachments: AttachmentClient;
  const contentSource = await attachmentOwnerSource();
  const enabled = new Set([
    plugin.manifest.id,
    contentSource.manifest.id,
    pdfSource.manifest.id,
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (owner) => join(root, owner),
  );
  cleanup.push(() => runtime.close());
  registerAttachmentCapabilities(runtime);
  runtime.providers.configure({
    get: () => undefined,
    set: async () => {},
    choose: async () => {
      throw new Error("Only the requested real provider should be registered");
    },
    changed() {},
    approve: async (request) => ({
      signal: request.context.signal,
      active: request.active,
      release() {},
    }),
  });
  const context: ToolContext = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    workspacePath: root,
    signal: new AbortController().signal,
  };
  const owned = new Set<string>();
  let resourceReads = 0;
  let intercept: ((id: string) => Promise<void>) | undefined;
  const loadContent = contentSource.load.bind(contentSource);
  contentSource.load = async () => {
    const module = await loadContent();
    return {
      activate: async (host) => {
        const contributions = (await module.activate(host))!;
        const service =
          contributions.services!["yomni.content.resources-read"]!;
        const read = service.methods.read!;
        return {
          ...contributions,
          services: {
            ...contributions.services,
            "yomni.content.resources-read": {
              ...service,
              methods: {
                ...service.methods,
                read: {
                  ...read,
                  call: async (input, caller) => {
                    const result = await read.call(input, caller);
                    resourceReads++;
                    await intercept?.(
                      (input as { path: string }).path.slice(11),
                    );
                    return result;
                  },
                },
              },
            },
          },
        };
      },
    };
  };
  const permissions = [
    {
      id: "yomni.conversation-workflow.read",
      title: "Read workflow",
      description: "Read attachment membership in the test conversation",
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
                call: async (input) => {
                  if (
                    (input as { args: string[] }).args[0] !== context.sessionId
                  )
                    return null;
                  return {
                    id: context.sessionId,
                    projectId: context.projectId,
                    messages: [
                      {
                        role: "user",
                        attachments: [...owned].map((id) => ({ id })),
                      },
                    ],
                  };
                },
              },
            },
          },
        },
      }),
    }),
  });
  enabled.add("yomni.conversation-workflow");
  runtime.add(contentSource);
  runtime.add(pdfSource);
  runtime.add(plugin);
  await runtime.reconcile(enabled);
  attachments = connectAttachmentClient(runtime);
  expect(runtime.list()[0]?.state, runtime.list()[0]?.error).toBe("active");
  const plugins: Pick<PluginService, "providerAvailable" | "providerExecute"> =
    {
      providerAvailable: (...args) => runtime.providers.isAvailable(...args),
      providerExecute: (...args) => runtime.providers.execute(...args),
    };
  const reader = {
    read: (id: string, scope: ToolContext, offset = 0) =>
      attachments
        .withScope({
          ...(scope.projectId === undefined
            ? {}
            : { projectId: scope.projectId }),
          sessionId: scope.sessionId,
          signal: scope.signal,
        })
        .read(id, offset, scope.signal),
  };
  const upload = async (name: string, bytes: Buffer) => {
    const file = await attachments.upload(name, bytes);
    owned.add(file.id);
    return file;
  };
  return {
    root,
    runtime,
    enabled,
    attachments,
    reader,
    plugins,
    context,
    owned,
    upload,
    resourceReads: () => resourceReads,
    intercept: (handler?: (id: string) => Promise<void>) => {
      intercept = handler;
    },
  };
}

test("the real speech plugin activates with its setup UI and exposes the attachment provider", async () => {
  const h = await harness(voiceSource);
  const file = await h.upload("speech.bin", Buffer.from("RIFF0000WAVEfmt "));
  expect(file.mimeType).toBe("audio/wav");
  // Admission validates all UI contributions before registering providers. A
  // malformed setup contribution used to disable even attachment transcription.
  await expect(h.reader.read(file.id, h.context)).rejects.toThrow(
    /Install the local speech model/,
  );
  expect(h.resourceReads()).toBe(0);
});

test("a misnamed XLSX is read through the real public document provider and can be continued", async () => {
  const h = await harness();
  const rows = [
    ["Product", "Revenue"],
    ...Array.from({ length: 1800 }, (_, index) => [
      `Product ${index.toString().padStart(4, "0")}`,
      index,
    ]),
  ];
  const file = await h.upload("workbook.bin", workbook(rows));
  expect(file.mimeType).toBe(
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  const first = (await h.reader.read(file.id, h.context)) as {
    content: string;
    nextOffset: number;
    revision: string;
    format: string;
  };
  expect(first.format).toBe("xlsx");
  expect(first.content).toContain("[Sheet Sales]");
  expect(first.content).toContain("Product 0000");
  expect(first.nextOffset).toBeGreaterThan(0);
  const second = (await h.reader.read(
    file.id,
    h.context,
    first.nextOffset,
  )) as {
    content: string;
    revision: string;
    nextOffset: number | null;
  };
  expect(second.revision).toBe(first.revision);
  expect(second.content).toContain("[Sheet Regions]");
  expect(second.content).toContain("West");
  expect(second.nextOffset).toBeNull();
  expect(h.resourceReads()).toBe(2);
}, 15_000);

test("both PDF readers use the shared parser and attachment reading survives disabling Filesystem", async () => {
  const h = await harness();
  const pdf = await h.upload(
    "evidence.bin",
    makePdf("Verified PDF attachment"),
  );
  expect(
    await h.plugins.providerExecute(
      "yomni.content",
      ATTACHMENT_DOCUMENT_CAPABILITY.id,
      1,
      { attachmentId: pdf.id, name: pdf.name, mimeType: pdf.mimeType },
      h.context,
      { id: "attachment-reader", sessionId: h.context.sessionId, locale: "en" },
      [ATTACHMENT_DOCUMENT_CAPABILITY],
    ),
  ).toMatchObject({
    format: "pdf",
    text: "[Page 1]\nVerified PDF attachment\n",
    truncated: false,
  });
  expect(h.resourceReads()).toBe(1);
  h.enabled.delete("yomni.filesystem");
  await h.runtime.reconcile(h.enabled);
  const docx = await h.upload(
    "notes.bin",
    await makeDocx("Verified Word attachment"),
  );
  expect(await h.reader.read(pdf.id, h.context)).toMatchObject({
    format: "pdf",
    pages: 1,
    content: "[Page 1]\nVerified PDF attachment",
    nextOffset: null,
  });
  expect(await h.reader.read(docx.id, h.context)).toMatchObject({
    format: "docx",
    content: "Verified Word attachment\n\n",
    nextOffset: null,
  });
  const scanned = await h.upload("scan.pdf", makePdf(""));
  await expect(h.reader.read(scanned.id, h.context)).rejects.toThrow(
    /OCR or visual recognition/,
  );
  expect(h.resourceReads()).toBe(1);
}, 15_000);

test("disabling the document provider prevents reuse of its previously extracted content", async () => {
  const h = await harness();
  const file = await h.upload(
    "data.xlsx",
    workbook([
      ["Item", "Count"],
      ["A", 3],
    ]),
  );
  expect(await h.reader.read(file.id, h.context)).toMatchObject({
    format: "xlsx",
  });
  h.enabled.delete(source.manifest.id);
  await h.runtime.reconcile(h.enabled);
  await expect(h.reader.read(file.id, h.context)).rejects.toThrow(
    /Enable a document extraction provider/,
  );
  expect(h.resourceReads()).toBe(1);
});

test("unknown binary formats give an actionable format conversion message", async () => {
  const h = await harness();
  const file = await h.upload("unknown.bin", Buffer.from([0, 0, 4, 255, 10]));
  await expect(h.reader.read(file.id, h.context)).rejects.toThrow(
    /Export this file as PDF, DOCX, XLSX, PPTX/,
  );
  expect(h.resourceReads()).toBe(0);
});

test("cancelling a public resource read does not populate or reuse extraction results", async () => {
  const h = await harness();
  const file = await h.upload("data.xlsx", workbook([["Cancel fixture", 1]]));
  const gate = resourceGate();
  h.intercept(() => gate.wait());
  const cancellation = new AbortController();
  const pending = h.reader.read(file.id, {
    ...h.context,
    signal: cancellation.signal,
  });
  const rejected = expect(pending).rejects.toThrow(/abort|cancel/i);
  await gate.entered;
  cancellation.abort(new Error("Attachment reading cancelled"));
  gate.release();
  await rejected;
  h.intercept();
  expect(await h.reader.read(file.id, h.context)).toMatchObject({
    format: "xlsx",
  });
  expect(h.resourceReads()).toBe(2);
});

test("changing the attachment during provider execution rejects a stale parsed result", async () => {
  const h = await harness();
  const original = workbook([["before", 1]], false);
  const changed = workbook([["after!", 1]], false);
  expect(changed.length).toBe(original.length);
  const file = await h.upload("data.xlsx", original);
  const gate = resourceGate();
  h.intercept(() => gate.wait());
  const pending = h.reader.read(file.id, h.context);
  const rejected = expect(pending).rejects.toThrow(/changed while parsing/);
  await gate.entered;
  await writeFile((await h.attachments.get(file.id)).path, changed);
  gate.release();
  await rejected;
  h.intercept();
  const current = (await h.reader.read(file.id, h.context)) as {
    content: string;
  };
  expect(current.content).toContain("after!");
  expect(current.content).not.toContain("before");
});

test("attachment_read checks current and pending conversation ownership before provider access", async () => {
  const h = await harness();
  const file = await h.upload("data.bin", workbook([["Authorized data", 5]]));
  const conversation = {
    projectId: h.context.projectId,
    messages: [] as { role: string; attachments: Attachment[] }[],
    pendingInputs: [{ role: "user", attachments: [file] }],
  };
  const extensionsModule = await extensionsSource.load();
  const f = await toolProviderFixture(
    extensionsModule.activate,
    {
      services: {
        conversations: {
          apiVersion: 1,
          call: async (_method: string, input: any) =>
            input.args[0] === h.context.sessionId ? conversation : undefined,
        } as never,
        attachments: {
          apiVersion: 1,
          call: async (
            method: string,
            input: any,
            scope: import("@yomni/contracts").ServiceCallScope,
          ) => {
            const client = h.attachments.withScope(scope!);
            return method === "read"
              ? client.read(input.id, input.offset)
              : client.get(input.id);
          },
        } as never,
      },
    },
    extensionsSource.manifest,
  );
  cleanup.push(() => f.close());
  const tool = {
    prepare: (input: unknown, context: ToolContext) =>
      f.prepare("attachment_read", input, context),
    execute: (input: unknown, context: ToolContext) =>
      f.invoke("attachment_read", input, context),
  };
  await expect(
    tool.prepare!(
      { attachmentId: file.id },
      { ...h.context, sessionId: "other" },
    ),
  ).rejects.toThrow(/conversation/);
  expect(
    await tool.prepare!({ attachmentId: file.id }, h.context),
  ).toMatchObject({
    executionTimeoutMs: 300_000,
  });
  await expect(
    tool.execute(
      { attachmentId: file.id },
      { ...h.context, sessionId: "other" },
    ),
  ).rejects.toThrow(/conversation/);
  await expect(
    tool.execute(
      { attachmentId: file.id },
      { ...h.context, projectId: "other" },
    ),
  ).rejects.toThrow(/conversation/);
  expect(h.resourceReads()).toBe(0);
  expect(
    await tool.execute({ attachmentId: file.id }, h.context),
  ).toMatchObject({ format: "xlsx" });
  expect(
    await tool.execute({ attachmentId: file.id }, h.context),
  ).not.toHaveProperty("path");
  conversation.pendingInputs = [];
  await expect(
    tool.execute({ attachmentId: file.id }, h.context),
  ).rejects.toThrow(/conversation/);
  expect(h.resourceReads()).toBe(2);
});
