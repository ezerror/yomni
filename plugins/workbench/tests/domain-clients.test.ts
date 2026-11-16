import { expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  FrontendServiceBroker,
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
} from "@yomni/plugin-host";
import { createFrontendServiceTransport } from "@yomni/plugin-sdk/frontend-services";
import type {
  FrontendServiceCallRequest,
  FrontendServiceOpenRequest,
} from "@yomni/contracts/frontend-services";
import {
  createApplicationClients,
  APPLICATION_DOMAIN_CONSUMES,
} from "@yomni/plugin-sdk/application-clients";

it("uses ordinary frontend transport with real data owners and no eager domain calls", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-workbench-clients-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, owner),
  );
  const require = createRequire(import.meta.url);
  const enabled = new Set<string>();
  const controller = new AbortController();
  const broker = new FrontendServiceBroker();
  const key = {};
  let calls = 0;
  try {
    for (const name of [
      "conversations",
      "run-state",
      "conversation-workflow",
      "workspaces",
      "projects",
    ]) {
      const directory = fileURLToPath(
        new URL("../../" + name + "/", import.meta.url),
      );
      const pkg = JSON.parse(
        await readFile(join(directory, "package.json"), "utf8"),
      );
      const declaration = JSON.parse(
        await readFile(join(directory, "yomni-manifest.json"), "utf8"),
      );
      const manifest = parsePluginPackage(pkg, declaration).manifest;
      const entry = join(directory, manifest.main!);
      runtime.add({
        manifest,
        resourcePath: directory,
        load: async () => {
          delete require.cache[require.resolve(entry)];
          return require(entry);
        },
      });
      enabled.add(manifest.id);
    }
    let consumer!: PluginContext;
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.workbench",
        name: "Workbench",
        version: "1.0.0",
        apiVersion: 1,
        main: "fixture",
        declarations: {},
        permissions: [
          "yomni.conversation-workflow.read",
          "yomni.conversation-workflow.write",
          "yomni.app-projects.read",
          "yomni.app-projects.write",
        ],
        consumes: Object.fromEntries(
          [
            "workflowQuery",
            "workflowWrite",
            "projects",
            "projectOperations",
          ].map((alias) => [
            alias,
            APPLICATION_DOMAIN_CONSUMES[
              alias as keyof typeof APPLICATION_DOMAIN_CONSUMES
            ],
          ]),
        ),
      }),
      load: async () => ({
        activate: async (host) => {
          consumer = host;
        },
      }),
    });
    enabled.add("example.workbench");
    await runtime.reconcile(enabled);
    expect(
      runtime
        .list()
        .filter((entry) => entry.state === "error")
        .map((entry) => ({ id: entry.manifest.id, error: entry.error })),
    ).toEqual([]);
    const source = {
      key,
      signal: controller.signal,
      scope: {},
      handle: (alias: string) => consumer.services![alias]!,
    };
    const transport = createFrontendServiceTransport(
      async (operation, input) => {
        calls++;
        if (operation === "call")
          return broker.call(source, input as FrontendServiceCallRequest);
        if (operation === "open")
          return broker.open(source, input as FrontendServiceOpenRequest);
        const { id } = input as { id: string };
        if (operation === "next") return broker.next(source, id);
        return broker.close(source, id);
      },
    );
    const clients = createApplicationClients(transport);
    expect(calls).toBe(0);
    const changes: string[] = [];
    const stop = clients.conversations.onChanged((change) =>
      changes.push(change.sessionId),
    );
    try {
      const chat = await clients.conversations.create(undefined, {
        hidden: true,
      });
      expect(chat).not.toHaveProperty("projectId");
      await clients.conversations.update(chat.id, { title: "Workbench chat" });
      expect(await clients.conversations.get(chat.id)).toMatchObject({
        title: "Workbench chat",
      });
      expect(await clients.conversations.catalog()).toMatchObject([
        { id: chat.id },
      ]);
      await expect.poll(() => changes).toContain(chat.id);
      const projects = await clients.projects.snapshot();
      expect(projects.revision).toBeGreaterThanOrEqual(0);
      expect(projects.snapshot.items).toEqual(expect.any(Array));
    } finally {
      stop();
    }
  } finally {
    controller.abort();
    broker.revoke(key);
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
