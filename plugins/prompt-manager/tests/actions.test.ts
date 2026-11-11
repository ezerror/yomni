import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import type { PluginContext } from "@yomni/contracts/plugin";
import { AGENT_SUPPORT_PROVIDER_CONTRACTS } from "@yomni/contracts/agent-support";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { packagedOwnerSource } from "../../../tools/test-fixtures/agent-tools-runtime";
import { activate } from "../src/index";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

it("binds settings scope to the host and refuses unknown or changed source edits before persistence", async () => {
  const storagePath = await mkdtemp(join(tmpdir(), "pal-prompt-actions-"));
  dirs.push(storagePath);
  const requests: (string | undefined)[] = [];
  const manifest = readPluginManifest(new URL("..", import.meta.url));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => {
      const directory = join(storagePath, owner);
      await mkdir(directory, { recursive: true });
      return directory;
    },
  );
  runtime.add(
    packagedOwnerSource(
      (process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR)
        ? join((process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR), "agent-support")
        : fileURLToPath(new URL("../../agent-support/", import.meta.url)),
    ),
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: "instructions",
      name: "Instructions",
      version: "1",
      apiVersion: 1,
      main: "fixture",
      permissions: ["pal.agent-support.read"],
      declarations: {},
      promptSections: [
        { id: "agents", description: "AGENTS.md", mode: "dynamic" },
      ],
      provides: {
        "instructions.agent-support.prompts":
          AGENT_SUPPORT_PROVIDER_CONTRACTS.prompts,
      },
    }),
    load: async () => ({
      activate: async (host) =>
        agentSupportContributions(host, {
          promptSections: [
            {
              id: "agents",
              provide: async (request) => {
                requests.push(request.projectId);
                return "Original";
              },
            },
          ],
        }),
    }),
  });
  runtime.add({ manifest, load: async () => ({ activate }) });
  let reader!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.prompt-reader",
      name: "Prompt reader",
      version: "1",
      apiVersion: 1,
      main: "fixture",
      permissions: ["pal.agent-support.intercept"],
      declarations: {},
      consumes: {
        editor: {
          ...AGENT_SUPPORT_PROVIDER_CONTRACTS.promptEditor,
          autoBind: true,
        },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        reader = host;
      },
    }),
  });
  try {
    await runtime.reconcile(
      new Set([
        "pal.agent-support",
        "instructions",
        manifest.id,
        "example.prompt-reader",
      ]),
    );
    expect(
      runtime
        .list()
        .map((entry) => entry.error)
        .filter(Boolean),
    ).toEqual([]);
    const context = {
      projectId: "one",
      sessionId: "session",
      runId: "",
      signal: new AbortController().signal,
    };
    const action = (id: string, value: unknown) =>
      runtime.commands.executeBound(
        manifest.id,
        `${manifest.id}.${id}`,
        value,
        context,
        {
          id: manifest.id,
          sessionId: context.sessionId,
          locale: "en",
          projectId: context.projectId,
        },
        manifest.declarations!.provides!.commands!.map((command) => command.id),
      );
    const edits = (projectId?: string) =>
      reader.services!.editor!.call("edits", projectId ? { projectId } : {}, {
        ...(projectId ? { projectId } : {}),
        signal: context.signal,
      });
    await expect(
      action("read", {
        scope: "project",
        projectId: "other",
      }),
    ).rejects.toThrow("Invalid command input");
    expect(requests).toEqual([]);
    const initial = (await action("read", { scope: "project" })) as {
      revision: number;
    };
    expect(requests).toEqual(["one"]);
    const edit = {
      owner: "instructions",
      id: "agents",
      originalText: "Original",
      text: "Edited",
    };
    await expect(
      action("save", {
        scope: "project",
        revision: initial.revision,
        edits: [{ ...edit, owner: "unknown" }],
      }),
    ).rejects.toThrow("no longer available");
    await expect(
      action("save", {
        scope: "project",
        revision: initial.revision,
        edits: [{ ...edit, originalText: "Old original" }],
      }),
    ).rejects.toThrow("SOURCE_CHANGED");
    expect(await edits(context.projectId)).toEqual([]);
    await action("save", {
      scope: "project",
      revision: initial.revision,
      edits: [edit],
    });
    expect(await edits(context.projectId)).toEqual([edit]);
    await expect(
      action("save", {
        scope: "project",
        revision: initial.revision,
        edits: [],
      }),
    ).rejects.toThrow("REVISION_CONFLICT");
    expect(await edits()).toEqual([]);
  } finally {
    await runtime.close();
  }
});
