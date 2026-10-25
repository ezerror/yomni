import { describe, it, expect, vi } from "vitest";
import { OpenerRegistry } from "../../../packages/plugin-host/src/opener-registry";
import { type PluginSource } from "@anypal/plugin-host";
import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolRegistry } from "@anypal/agent-host";
import type {
  PluginModule,
  PluginPermission,
  ProjectOpenerContribution,
} from "@anypal/contracts";

const opener = (
  id: string,
  installed = true,
  open: ProjectOpenerContribution["open"] = async () => {},
): ProjectOpenerContribution => ({
  id,
  label: id,
  available: async () => installed,
  open,
});

describe("project openers", () => {
  it("lists only installed openers from available owners", async () => {
    const registry = new OpenerRegistry((owner) => owner === "allowed");
    registry.register("denied", [opener("denied.hidden")]);
    registry.register("allowed", [
      opener("allowed.code"),
      opener("allowed.missing", false),
    ]);
    expect(await registry.list()).toEqual([
      { id: "allowed.code", label: "allowed.code" },
    ]);
  });

  it("rejects a duplicate owner and releases the id on dispose", async () => {
    const registry = new OpenerRegistry(() => true);
    const dispose = registry.register("one", [opener("one.code")]);
    expect(() => registry.register("one", [opener("one.other")])).toThrow(
      "Duplicate opener owner",
    );
    expect(await registry.list()).toHaveLength(1);
    dispose();
    expect(await registry.list()).toEqual([]);
    expect(() => registry.register("one", [opener("one.other")])).not.toThrow();
  });

  it("treats a failing probe as not installed", async () => {
    const registry = new OpenerRegistry(() => true);
    registry.register("broken", [
      {
        ...opener("broken.code"),
        available: async () => {
          throw new Error("probe failed");
        },
      },
    ]);
    expect(await registry.list()).toEqual([]);
    expect(await registry.open("broken.code", "D:/project")).toBe(false);
  });

  it("launches with the directory the host resolved and refuses unknown ids", async () => {
    const registry = new OpenerRegistry(() => true);
    const open = vi.fn(async () => {});
    registry.register("one", [opener("one.code", true, open)]);
    expect(await registry.open("one.code", "D:/project")).toBe(true);
    expect(open).toHaveBeenCalledWith("D:/project", expect.anything());
    expect(await registry.open("one.absent", "D:/project")).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("refuses to launch an opener whose owner became unavailable", async () => {
    let allowed = true;
    const registry = new OpenerRegistry(() => allowed);
    const open = vi.fn(async () => {});
    registry.register("one", [opener("one.code", true, open)]);
    expect(await registry.list()).toHaveLength(1);
    allowed = false;
    expect(await registry.open("one.code", "D:/project")).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("scopes availability to the queried project", async () => {
    const registry = new OpenerRegistry(
      (owner, project) => owner === "one" && project === "project-a",
    );
    registry.register("one", [opener("one.code")]);
    expect(await registry.list("project-a")).toEqual([
      { id: "one.code", label: "one.code" },
    ]);
    // A plugin enabled for one project must not leak openers into another, and
    // an unscoped query must not fall back to machine-wide availability.
    expect(await registry.list("project-b")).toEqual([]);
    expect(await registry.list()).toEqual([]);
    expect(await registry.open("one.code", "D:/project", "project-b")).toBe(
      false,
    );
    expect(await registry.open("one.code", "D:/project", "project-a")).toBe(
      true,
    );
  });
});

const source = (
  id: string,
  module: PluginModule,
  permissions: readonly PluginPermission[] = [],
): PluginSource => ({
  manifest: {
    declarations: {},
    apiVersion: 1,
    id,
    name: id,
    version: "1.0.0",
    main: "index.cjs",
    permissions,
    contributions: ["openers"],
  },
  load: async () => module,
});

const runtime = (permissions: readonly PluginPermission[]) => {
  const value = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "storage",
  );
  value.add(
    source(
      "example.openers",
      { activate: async () => ({ openers: [opener("example.openers.code")] }) },
      permissions,
    ),
  );
  return value;
};

describe("opener contribution validation", () => {
  it("requires process.spawn and registers nothing without it", async () => {
    const value = runtime([]);
    await value.reconcile(new Set(["example.openers"]));
    expect(value.list()[0]?.state).toBe("error");
    expect(value.list()[0]?.error).toContain("pal.process.spawn");
    expect(await value.openers.list()).toEqual([]);
  });

  it("accepts an owner-prefixed opener once the permission is declared", async () => {
    const value = runtime(["pal.process.spawn"]);
    await value.reconcile(new Set(["example.openers"]));
    expect(value.list()[0]?.state).toBe("active");
    expect(await value.openers.list()).toEqual([
      { id: "example.openers.code", label: "example.openers.code" },
    ]);
  });

  it("rejects an opener id that is not owner-prefixed", async () => {
    const value = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    value.add(
      source(
        "example.openers",
        { activate: async () => ({ openers: [opener("vscode")] }) },
        ["pal.process.spawn"],
      ),
    );
    await value.reconcile(new Set(["example.openers"]));
    expect(value.list()[0]?.state).toBe("error");
    expect(value.list()[0]?.error).toContain("Invalid opener contributions");
  });

  it("releases the opener entry when the plugin is disabled", async () => {
    const value = runtime(["pal.process.spawn"]);
    await value.reconcile(new Set(["example.openers"]));
    expect(await value.openers.list()).toHaveLength(1);
    await value.reconcile(new Set());
    expect(await value.openers.list()).toEqual([]);
  });

  it("resolves opener availability against the queried project", async () => {
    const value = new PluginRuntime(
      new ToolRegistry(),
      (_id, project) => project === "project-a",
      async () => "storage",
    );
    value.add(
      source(
        "example.openers",
        {
          activate: async () => ({ openers: [opener("example.openers.code")] }),
        },
        ["pal.process.spawn"],
      ),
    );
    await value.reconcile(new Set(["example.openers"]));
    expect(await value.openers.list("project-a")).toHaveLength(1);
    // The runtime must pass the project through instead of probing globally.
    expect(await value.openers.list("project-b")).toEqual([]);
  });
});
