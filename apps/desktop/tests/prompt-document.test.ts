import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
type DomainPluginContext = PluginContext & AgentPluginCapabilities;
import { describe, expect, it, vi } from "vitest";
import { PromptDocumentRegistry } from "../../../packages/agent-host/src/prompt-document-registry";
import { AgentPluginRuntime } from "@yomni/agent-host";
import { ToolRegistry } from "@yomni/tool-runtime";
import {
  promptBlockKey,
  serializePromptDocument,
  type PluginContext,
  type PromptDocumentBlock,
  type PluginPermission,
} from "@yomni/contracts";

const blocks: PromptDocumentBlock[] = [
  { owner: "agent", id: "base", kind: "base", text: "Original base" },
  {
    owner: "instructions",
    id: "agents",
    kind: "project",
    source: "AGENTS.md",
    text: "Original project",
  },
  { owner: "yomni.host", id: "role", kind: "runtime", text: "Host role" },
];
const request = { projectId: "one", signal: new AbortController().signal };

describe("prompt document", () => {
  it("uses exact source identities, keeps provenance and leaves host roles intact", async () => {
    const registry = new PromptDocumentRegistry(() => true);
    registry.registerEditor("manager", {
      edits: async () => [
        {
          owner: "agent",
          id: "base",
          originalText: "Original base",
          text: "Edited base",
        },
        {
          owner: "instructions",
          id: "agents",
          originalText: "Original project",
          text: "",
          disabled: true,
        },
        { owner: "other", id: "base", originalText: "", text: "Unrelated" },
        {
          owner: "yomni.host",
          id: "role",
          originalText: "",
          text: "Replace role",
        },
      ],
    });
    const result = await registry.transform(blocks, request);
    expect(result[0]).toEqual({ ...blocks[0], text: "Edited base" });
    expect(result[1]).toEqual({ ...blocks[1], text: "" });
    expect(result[2]).toEqual(blocks[2]);
    expect(blocks[0]?.text).toBe("Original base");
    expect(serializePromptDocument(result)).toContain("Host role");
    expect(serializePromptDocument(result)).not.toContain("Original project");
  });

  it("revokes editors after asynchronous collection and respects project scope", async () => {
    let available = true;
    const registry = new PromptDocumentRegistry(
      (_owner, project) => available && project === "one",
    );
    const edits = vi.fn(async () => {
      available = false;
      return [
        { owner: "agent", id: "base", originalText: "", text: "Changed" },
      ];
    });
    registry.registerEditor("manager", { edits });
    expect(
      await registry.transform(blocks, { ...request, projectId: "two" }),
    ).toEqual(blocks);
    expect(edits).not.toHaveBeenCalled();
    expect(await registry.transform(blocks, request)).toEqual(blocks);
    expect(registry.hasEditor("one")).toBe(false);
  });

  it("isolates failed or invalid editors and propagates caller cancellation", async () => {
    const registry = new PromptDocumentRegistry(() => true);
    registry.registerEditor("manager", {
      edits: async () => {
        throw new Error("failed");
      },
    });
    expect(await registry.transform(blocks, request)).toEqual(blocks);
    const controller = new AbortController();
    controller.abort();
    await expect(
      registry.transform(blocks, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(promptBlockKey({ owner: "a", id: "b:c" })).not.toBe(
      promptBlockKey({ owner: "a:b", id: "c" }),
    );
  });

  it("requires explicit permissions and revokes inspection on disable", async () => {
    let enabled = true;
    let api: DomainPluginContext["promptDocuments"];
    const runtime = new AgentPluginRuntime(
      new ToolRegistry(),
      () => enabled,
      async () => "storage",
    );
    runtime.agent.promptDocuments.preview = async () => blocks;
    const add = (id: string, permissions: PluginPermission[], editor = false) =>
      runtime.add({
        manifest: {
          declarations: {},
          apiVersion: 1,
          id,
          name: id,
          version: "1",
          main: "index.cjs",
          permissions,
        },
        load: async () => ({
          activate: async (host: DomainPluginContext) => {
            if (id === "allowed") api = host.promptDocuments;
            if (id === "denied") expect(host.promptDocuments).toBeUndefined();
            return editor ? { promptEditor: { edits: async () => [] } } : {};
          },
        }),
      });
    add("allowed", ["yomni.prompts.read"]);
    add("denied", []);
    add("writer", [], true);
    await runtime.reconcile(new Set(["allowed", "denied", "writer"]));
    expect(
      runtime.list().find((item) => item.manifest.id === "writer")?.state,
    ).toBe("error");
    expect(await api!.inspect(request)).toEqual(blocks);
    enabled = false;
    await runtime.reconcile(new Set());
    await expect(api!.inspect(request)).rejects.toThrow("unavailable");
    await runtime.close();
  });
});
