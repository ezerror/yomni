import { expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type PluginContext,
  type ProjectCatalogEvent,
} from "@anypal/contracts";
import { projectOwnerSources } from "./fixtures/project-owner";

it("gives project controls and external readers the same packaged project owner and committed events", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-project-consumers-"));
  const providers = await projectOwnerSources();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  for (const provider of providers) runtime.add(provider);
  const handles: Record<string, PluginContext["services"]> = {};
  for (const [id, writable] of [
    ["example.shell", true],
    ["example.reader", false],
  ] as const)
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        apiVersion: 1,
        version: "1.0.0",
        main: "fixture.js",
        declarations: {},
        permissions: [
          "pal.app-projects.read",
          ...(writable ? ["pal.app-projects.write"] : []),
        ],
        consumes: {
          projects: { ...PROJECT_CATALOG_CONTRACT, autoBind: true },
          projectOperations: {
            ...PROJECT_OPERATIONS_CONTRACT,
            autoBind: true,
            optional: !writable,
          },
        },
      }),
      load: async () => ({
        activate: async (context) => {
          handles[id] = context.services;
        },
      }),
    });
  try {
    await runtime.reconcile(
      new Set([
        ...providers.map((provider) => provider.manifest.id),
        "example.shell",
        "example.reader",
      ]),
    );
    expect(
      runtime.list().every((entry) => entry.state === "active"),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    const read = handles["example.reader"]!.projects!;
    const write = handles["example.shell"]!.projectOperations!;
    expect(handles["example.reader"]!.projectOperations).toBeUndefined();
    await expect(
      read.call("get", { id: "default" }, { projectId: "other" }),
    ).rejects.toThrow("scope mismatch");
    const stream = read.subscribe("changed");
    const change = stream.next();
    await write.call("rename", { id: "default", name: "Renamed" });
    expect((await change).value as ProjectCatalogEvent).toMatchObject({
      revision: 1,
      snapshot: { items: [{ name: "Renamed" }] },
    });
    expect(
      JSON.parse(
        await readFile(join(root, "pal.app-projects", "projects.json"), "utf8"),
      ).items[0].name,
    ).toBe("Renamed");
    const pending = stream.next().then(
      () => "resolved",
      () => "revoked",
    );
    await runtime.reconcile(new Set(["example.shell", "example.reader"]));
    expect(await pending).toBe("revoked");
    await expect(
      write.call("rename", { id: "default", name: "Stopped" }),
    ).rejects.toThrow();
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
