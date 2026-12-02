import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { PluginRuntime, type PluginSource } from "@yomni/plugin-host";
import { buildPlugin } from "@yomni/plugin-build";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import {
  ATTACHMENT_CONTENT_CONTRACT,
  ATTACHMENT_CATALOG_CONTRACT,
  ATTACHMENT_UPLOADS_CONTRACT,
  ATTACHMENT_IMPORTS_CONTRACT,
  ATTACHMENT_MATERIALS_READ_CONTRACT,
  ATTACHMENT_MATERIALS_WRITE_CONTRACT,
} from "@yomni/contracts/attachments";
import {
  ATTACHMENT_DOCUMENT_CAPABILITY,
  ATTACHMENT_AUDIO_CAPABILITY,
  PDF_TEXT_CONTRACT,
  type PdfTextRequest,
  type PluginManifest,
  type ServiceCallContext,
  type ServiceHandle,
} from "@yomni/contracts";
import { makePdf, makeDocx } from "./attachment-files";

const require = createRequire(import.meta.url);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
let compiled: ReturnType<typeof buildPlugin> | undefined;
const contracts = {
  content: ATTACHMENT_CONTENT_CONTRACT,
  catalog: ATTACHMENT_CATALOG_CONTRACT,
  uploads: ATTACHMENT_UPLOADS_CONTRACT,
  imports: ATTACHMENT_IMPORTS_CONTRACT,
  materialsRead: ATTACHMENT_MATERIALS_READ_CONTRACT,
  materialsWrite: ATTACHMENT_MATERIALS_WRITE_CONTRACT,
};
async function fixture(root?: string) {
  const built = await (compiled ??= buildPlugin(
    fileURLToPath(new URL("../", import.meta.url)),
  ));
  root ??= await mkdtemp(join(tmpdir(), "yomni-content-owner-"));
  const directory = root;
  const storage = join(root, "yomni.content");
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(directory, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  const source: PluginSource = {
    manifest: built.manifest,
    load: async () => {
      delete require.cache[require.resolve(built.output!)];
      return require(built.output!);
    },
  };
  runtime.add(source);
  const consumers = [
    {
      id: "example.content-workflow",
      permissions: ["yomni.fs.read", "yomni.fs.write"],
      aliases: Object.keys(contracts),
    },
    {
      id: "example.content-reader",
      permissions: ["yomni.fs.read"],
      aliases: ["catalog", "materialsRead"],
    },
    {
      id: "example.content-uploader",
      permissions: ["yomni.fs.write"],
      aliases: ["uploads", "materialsWrite"],
    },
  ];
  const handles = new Map<string, Readonly<Record<string, ServiceHandle>>>();
  for (const consumer of consumers) {
    const manifest: PluginManifest = {
      id: consumer.id,
      name: consumer.id,
      version: "1.0.0",
      apiVersion: 1,
      main: "consumer.js",
      permissions: consumer.permissions,
      declarations: {},
      consumes: Object.fromEntries(
        consumer.aliases.map((alias) => [
          alias,
          { ...contracts[alias as keyof typeof contracts], autoBind: true },
        ]),
      ),
    };
    runtime.add({
      manifest,
      load: async () => ({
        activate: async (context) => {
          handles.set(consumer.id, context.services!);
        },
      }),
    });
  }
  const wanted = new Set([
    source.manifest.id,
    ...consumers.map((consumer) => consumer.id),
  ]);
  await runtime.reconcile(wanted);
  expect(
    runtime.available(source.manifest.id),
    JSON.stringify(
      runtime
        .list()
        .map((entry) => ({ id: entry.manifest.id, error: entry.error })),
    ),
  ).toBe(true);
  const client = (owner = consumers[0]!.id, projectId?: string) =>
    new AttachmentClient(
      handles.get(owner)!,
      projectId === undefined ? undefined : { projectId },
    );
  return { root, storage, runtime, source, wanted, handles, client };
}

it("constructs its own storage, persists uploads across restart and clones/deletes independent real bytes", async () => {
  const first = await fixture();
  const client = first.client();
  const item = await client.upload(
    "Source.txt",
    Buffer.from("Actual persisted source"),
    "Display excerpt",
  );
  const file = await client.get(item.id);
  expect(file.path.startsWith(join(first.storage, "attachments"))).toBe(true);
  expect(await readFile(file.path, "utf8")).toBe("Actual persisted source");
  const copied = await client.clone(item.id);
  expect(copied.id).not.toBe(item.id);
  expect(copied).toMatchObject({
    name: item.name,
    size: item.size,
    mimeType: item.mimeType,
    previewText: "Display excerpt",
  });
  await client.remove([item.id]);
  await expect(client.get(item.id)).rejects.toThrow("unavailable");
  expect(await client.extract(copied.id)).toMatchObject({
    text: "Actual persisted source",
    attachment: copied,
  });
  await first.runtime.close();
  await expect(client.get(copied.id)).rejects.toThrow();
  const reopened = await fixture(first.root);
  expect(await reopened.client().resolve([copied.id])).toEqual([copied]);
  expect(await reopened.client().read(copied.id)).toMatchObject({
    content: "Actual persisted source",
    offsetUnit: "utf16-code-units",
    nextOffset: null,
  });
  await reopened.client().remove([copied.id]);
  expect(await readdir(join(reopened.storage, "attachments"))).toEqual([]);
});

it("accepts complete large attachment batches through the actual clone service and SDK", async () => {
  const f = await fixture(),
    client = f.client();
  const files = Array.from({ length: 12 }, (_, index) => ({
    name: `file-${index}.txt`,
    bytes: new Uint8Array(index === 11 ? 26 * 1024 * 1024 : 1),
  }));
  const uploaded = await client.uploadMany(files);
  expect(uploaded).toHaveLength(12);
  expect(
    (await client.resolve(uploaded.map((file) => file.id))).map(
      (file) => file.size,
    ),
  ).toEqual(files.map((file) => file.bytes.byteLength));
  expect((await client.bytes(uploaded[11]!.id)).bytes.byteLength).toBe(
    26 * 1024 * 1024,
  );
});

it("keeps read/upload service admission separate and validates actual material caller/project provenance", async () => {
  const owner = await fixture();
  const uploader = owner.client("example.content-uploader");
  const item = await uploader.upload(
    "Read.txt",
    Buffer.from("read-only proof"),
  );
  expect(
    await owner.client("example.content-reader").extract(item.id),
  ).toMatchObject({ text: "read-only proof" });
  await expect(uploader.get(item.id)).rejects.toThrow("provider");
  await expect(
    owner
      .client("example.content-reader")
      .upload("denied.txt", Buffer.from("denied")),
  ).rejects.toThrow("provider");
  const scoped = owner.client("example.content-workflow", "project");
  const scope = { owner: "example.content-workflow", projectId: "project" };
  const [material] = await scoped.uploadMaterials(scope, [
    { name: "Material.txt", bytes: Buffer.from("material body") },
  ]);
  expect(await scoped.resolveMaterials(scope, [material!.id])).toEqual([
    material,
  ]);
  await expect(
    scoped.uploadMaterials({ ...scope, owner: "forged" }, []),
  ).rejects.toThrow("outside source");
  await expect(
    owner
      .client("example.content-workflow", "other-project")
      .resolveMaterials(scope, [material!.id]),
  ).rejects.toThrow("outside source");
  await expect(
    owner
      .client("example.content-reader", "project")
      .resolveMaterials({ ...scope, owner: "example.content-reader" }, [
        material!.id,
      ]),
  ).rejects.toThrow("outside source");
  expect(await scoped.extractMaterial(scope, material!.id)).toMatchObject({
    text: "material body",
  });
});

it("routes PDF extraction to a late-bound service with scoped cancellation and cached attachment results", async () => {
  const owner = await fixture();
  const client = owner.client().withScope({
    projectId: "project",
    sessionId: "session",
  });
  const bytes = makePdf("Owner PDF evidence");
  const pdf = await client.upload("Evidence.pdf", bytes, "Preview");
  await expect(client.extract(pdf.id)).rejects.toThrow(
    "Enable a PDF text extraction provider",
  );
  const provider: PluginManifest = {
    id: "yomni.pdf-text",
    name: "PDF Text",
    version: "1.0.0",
    apiVersion: 1,
    main: "pdf.js",
    permissions: ["yomni.fs.read"],
    contributions: ["services"],
    provides: { "yomni.pdf-text.parser": PDF_TEXT_CONTRACT },
    declarations: {
      provides: {
        access: [
          {
            id: "yomni.pdf-text.extract",
            title: "Extract PDF text",
            description: "Read text from PDF attachment bytes",
            effect: "read",
            scope: "global",
            target: {
              kind: "service-method",
              contract: PDF_TEXT_CONTRACT.contract,
              operation: "extract",
            },
          },
        ],
      },
    },
  };
  const result = {
    text: "[Page 1]\nOwner PDF evidence",
    pages: 1,
    truncated: true,
  };
  const extract = vi.fn(
    async (_input: unknown, _context: ServiceCallContext) => result,
  );
  let received!: (signal: AbortSignal) => void;
  const entered = new Promise<AbortSignal>((resolve) => {
    received = resolve;
  });
  extract.mockImplementationOnce((_, context) => {
    received(context.signal);
    return new Promise((_, reject) => {
      context.signal.addEventListener(
        "abort",
        () => reject(context.signal.reason),
        { once: true },
      );
    });
  });
  owner.runtime.add({
    manifest: provider,
    load: async () => ({
      activate: async () => ({
        services: {
          "yomni.pdf-text.parser": {
            ...PDF_TEXT_CONTRACT,
            methods: {
              extract: {
                requiredPermissions: ["yomni.fs.read"],
                call: extract,
              },
            },
          },
        },
      }),
    }),
  });
  await owner.runtime.reconcile(new Set([...owner.wanted, provider.id]));
  expect(
    owner.runtime.available(provider.id),
    owner.runtime.list().find((entry) => entry.manifest.id === provider.id)
      ?.error,
  ).toBe(true);
  const controller = new AbortController();
  const cancelled = expect(
    client.extract(pdf.id, controller.signal),
  ).rejects.toThrow();
  const providerSignal = await entered;
  expect(providerSignal.aborted).toBe(false);
  controller.abort();
  await cancelled;
  expect(providerSignal.aborted).toBe(true);
  const parsed = await client.extract(pdf.id);
  expect(parsed).toMatchObject({
    ...result,
    attachment: pdf,
    format: "pdf",
    warnings: [],
  });
  expect(parsed.revision).toMatch(/^[0-9a-f]{64}$/);
  expect(await client.read(pdf.id)).toMatchObject({
    content: result.text,
    nextOffset: null,
    revision: parsed.revision,
    pages: result.pages,
    truncated: true,
  });
  expect(extract).toHaveBeenCalledTimes(2);
  const [input, context] = extract.mock.calls[1]!;
  const request = input as PdfTextRequest;
  expect(request.layout).toBe("flow");
  expect(request.bytes).toEqual(new Uint8Array(bytes));
  expect(context).toMatchObject({
    caller: "yomni.content",
    projectId: "project",
    sessionId: "session",
  });
  await writeFile(
    (await client.get(pdf.id)).path,
    makePdf("Newer PDF evidence"),
  );
  expect((await client.extract(pdf.id)).revision).not.toBe(parsed.revision);
  expect(extract).toHaveBeenCalledTimes(3);
});

it("owns real DOCX workers and terminates every started worker before runtime close resolves", async () => {
  const terminate = vi.spyOn(Worker.prototype, "terminate");
  const clientOwner = await fixture();
  const client = clientOwner.client();
  const word = await client.upload(
    "Evidence.docx",
    await makeDocx("Owner Word evidence"),
  );
  expect(await client.extract(word.id)).toMatchObject({
    format: "docx",
    text: "Owner Word evidence\n\n",
  });
  expect(terminate).toHaveBeenCalledTimes(1);
  const workers = [...terminate.mock.contexts] as Worker[];
  await clientOwner.runtime.close();
  expect(workers.every((worker) => worker.threadId === -1)).toBe(true);
});

it("returns actual image bytes and retains annotation metadata through cloning", async () => {
  const owner = await fixture();
  const bytes = Buffer.from("89504e470d0a1a0a0000", "hex");
  const annotation = {
    id: "annotation",
    number: 1,
    pageId: "page",
    url: "https://example.invalid",
    title: "Page",
    comment: "Look",
    mode: "region" as const,
    text: "",
    context: "",
    bounds: { x: 0, y: 0, width: 10, height: 10 },
  };
  const item = await owner
    .client()
    .upload("Image.png", bytes, undefined, annotation);
  expect(await owner.client().image(item.id)).toEqual({
    mimeType: "image/png",
    data: bytes.toString("base64"),
  });
  const copied = await owner.client().clone(item.id);
  expect(copied.browserAnnotation).toEqual(annotation);
  await expect(owner.client().read(item.id)).rejects.toThrow("图像");
});

it("imports through its own bounded file handles and rolls back incomplete batches without old-schema recovery", async () => {
  const owner = await fixture();
  const path = join(owner.root, "import.txt");
  await writeFile(path, "imported content");
  const imported = await owner.client().importFile(path);
  expect(await owner.client().extract(imported.id)).toMatchObject({
    text: "imported content",
  });
  await expect(
    owner.client().importFiles([path, join(owner.root, "missing")]),
  ).rejects.toThrow();
  expect(await readdir(join(owner.storage, "attachments"))).toEqual([
    imported.id,
  ]);
  const metadata = join(
    owner.storage,
    "attachments",
    imported.id,
    "metadata.json",
  );
  await writeFile(
    metadata,
    JSON.stringify({ ...imported, mimeType: "application/octet-stream" }),
  );
  expect((await owner.client().get(imported.id)).mimeType).toBe(
    "application/octet-stream",
  );
});

it("routes Office and audio through standard declared providers with metadata-only inputs and source revisions", async () => {
  const owner = await fixture();
  const client = new AttachmentClient(
    owner.handles.get("example.content-workflow")!,
    { projectId: "project", sessionId: "session" },
  );
  const document = await client.upload(
    "Sheet.xlsx",
    Buffer.from("fixture document"),
  );
  await expect(client.extract(document.id)).rejects.toThrow(
    "Enable a document extraction provider",
  );
  const capabilities = [
    ATTACHMENT_DOCUMENT_CAPABILITY,
    ATTACHMENT_AUDIO_CAPABILITY,
  ];
  const registration = owner.runtime.providers.register(
    "yomni.host.attachments",
    capabilities,
    [],
    new AbortController().signal,
    true,
  );
  cleanup.push(async () => registration());
  owner.runtime.providers.configure({
    get: () => undefined,
    set: async () => {},
    choose: async (_capability, providers) => ({
      id: providers[0]!.id,
      remember: false,
    }),
    changed() {},
    approve: async (request) => ({
      signal: request.context.signal,
      active: request.active,
      release() {},
    }),
  });
  const commands = capabilities.map((capability, index) => ({
    id: `example.parser.${index === 0 ? "document" : "audio"}`,
    title: "Parse attachment",
    visibility: "public" as const,
    readOnly: true,
    requiredPermissions: ["yomni.fs.read"],
    inputSchema: capability.inputSchema,
  }));
  const providers = capabilities.map((capability, index) => ({
    id: commands[index]!.id,
    capability: capability.id,
    version: 1,
    title: "Attachment parser",
    command: commands[index]!.id,
  }));
  const inputs: unknown[] = [];
  const contexts: unknown[] = [];
  const parser: PluginManifest = {
    id: "example.parser",
    name: "Parser",
    version: "1.0.0",
    apiVersion: 1,
    main: "parser.js",
    permissions: ["yomni.fs.read"],
    contributions: ["commands", "providers"],
    declarations: { provides: { commands, providers } },
  };
  owner.runtime.add({
    manifest: parser,
    load: async () => ({
      activate: async () => ({
        providers,
        commands: commands.map((command, index) => ({
          ...command,
          run: async (input, execution) => {
            inputs.push(input);
            contexts.push(execution.context);
            return {
              text: index === 0 ? "Parsed spreadsheet" : "Transcribed audio",
              format: index === 0 ? "xlsx" : "audio",
              truncated: false,
              warnings: [],
              ...(index === 0 ? {} : { durationSeconds: 1.5 }),
            };
          },
        })),
      }),
    }),
  });
  await owner.runtime.reconcile(new Set([...owner.wanted, parser.id]));
  expect(
    owner.runtime.available(parser.id),
    owner.runtime.list().find((entry) => entry.manifest.id === parser.id)
      ?.error,
  ).toBe(true);
  const extracted = await client.extract(document.id);
  expect(extracted).toMatchObject({
    text: "Parsed spreadsheet",
    format: "xlsx",
    attachment: document,
  });
  expect(extracted.revision).toMatch(/^[0-9a-f]{64}$/);
  expect(inputs[0]).toEqual({
    attachmentId: document.id,
    name: document.name,
    mimeType: document.mimeType,
  });
  expect(contexts[0]).toMatchObject({
    projectId: "project",
    sessionId: "session",
  });
  const audio = await client.upload("Voice.wav", Buffer.from("RIFF0000WAVE"));
  expect(await client.read(audio.id)).toMatchObject({
    content: "Transcribed audio",
    format: "audio",
    durationSeconds: 1.5,
  });
});
