import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type PluginContext,
  type ProjectCatalogEvent,
} from "@anypal/contracts";
import { projectsSource } from "../src/main/plugins/embedded/projects";
import {
  ProjectService,
  type ProjectCatalogState,
} from "../src/main/projects/project-service";

it("gives shell and external consumers the same declared project reads, writes and committed events", async () => {
  let saved: ProjectCatalogState | undefined;
  const save = vi.fn(async (value: ProjectCatalogState) => {
    saved = structuredClone(value);
  });
  const projects = new ProjectService(
    { load: async (initial) => initial, save },
    "/workspace",
    {
      ensure: async (path) => path,
      resolve: async (path) => path,
      create: async (parent, name) => `${parent}/${name}`,
      basename: (path) => path.split("/").at(-1)!,
      samePath: (a, b) => a === b,
    },
  );
  await projects.initialize();
  const ports = {
    listOpeners: vi.fn(() => [{ id: "example.editor" }]),
    openProjectWith: vi.fn(async () => true),
    revealPath: vi.fn(async () => ""),
    remove: (id: string) => projects.remove(id),
  };
  const provider = projectsSource(projects, ports);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  runtime.add(provider);
  const handles: Record<string, PluginContext["services"]> = {};
  for (const [id, writable] of [
    ["example.shell", true],
    ["example.reader", false],
  ] as const) {
    runtime.add({
      manifest: parsePluginManifest({
        id,
        name: id,
        apiVersion: 1,
        version: "1.0.0",
        main: "embedded",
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
      async load() {
        return {
          async activate(context) {
            handles[id] = context.services;
          },
        };
      },
    });
  }
  const wanted = new Set([
    provider.manifest.id,
    "example.shell",
    "example.reader",
  ]);
  try {
    await runtime.reconcile(wanted);
    expect(
      runtime.list().every((entry) => entry.state === "active"),
      JSON.stringify(runtime.list()),
    ).toBe(true);
    const read = handles["example.reader"]!.projects!;
    const write = handles["example.shell"]!.projectOperations!;
    expect(handles["example.reader"]!.projectOperations).toBeUndefined();
    expect(await read.call("list", {})).toEqual(projects.snapshot());
    await expect(
      read.call("get", { id: "default" }, { projectId: "other" }),
    ).rejects.toThrow("scope mismatch");
    const stream = read.subscribe("changed");
    const change = stream.next();
    await write.call("rename", { id: "default", name: "Renamed" });
    const event = (await change).value as ProjectCatalogEvent;
    expect(event).toMatchObject({
      revision: 1,
      snapshot: { items: [{ name: "Renamed" }] },
    });
    expect(saved?.items[0]?.name).toBe("Renamed");
    save.mockRejectedValueOnce(new Error("disk full"));
    await expect(
      write.call("rename", { id: "default", name: "Unsaved" }),
    ).rejects.toThrow("disk full");
    expect(projects.versionedSnapshot().revision).toBe(1);
    expect(projects.get("default").name).toBe("Renamed");
    await write.call("openWith", { id: "default", opener: "example.editor" });
    expect(ports.openProjectWith).toHaveBeenCalledWith(
      "example.editor",
      "/workspace",
      "default",
    );
    const pending = stream.next().then(
      () => "resolved",
      () => "revoked",
    );
    await runtime.reconcile(new Set(["example.shell", "example.reader"]));
    expect(await pending).toBe("revoked");
    await expect(
      write.call("rename", { id: "default", name: "Stopped" }),
    ).rejects.toThrow();
    expect(projects.get("default").name).toBe("Renamed");
  } finally {
    await runtime.close();
  }
});
