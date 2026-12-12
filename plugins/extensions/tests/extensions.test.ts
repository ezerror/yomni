import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { activate } from "../src/index";
import { readPluginManifest } from "../../../packages/plugin-host/src/testing";
import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts";

const manifest = readPluginManifest(new URL("..", import.meta.url));
async function fixture(attachmentRole: "user" | "tool" = "user") {
  const sessionId = randomUUID(),
    resourceId = randomUUID(),
    attachmentId = randomUUID();
  const calls: {
    alias: string;
    method: string;
    input: any;
    scope?: ServiceCallScope;
  }[] = [];
  const handle = (alias: string): ServiceHandle => ({
    apiVersion: 1,
    async call(method, input: any, scope) {
      calls.push({ alias, method, input, ...(scope ? { scope } : {}) });
      if (alias === "conversations")
        return {
          id: sessionId,
          workspaceBinding: { resourceId },
          messages: [{ role: attachmentRole, attachments: [{ id: attachmentId }] }],
        };
      if (alias === "attachments" && method === "read")
        return {
          content: "Document page",
          nextOffset: null,
          offset: input.offset,
        };
      if (alias === "skills")
        return [
          {
            id: "skill.one",
            invocationId: "one",
            enabled: true,
            scopeEnabled: true,
            shadowed: false,
          },
        ];
      if (alias === "skillManagement" && method === "resolve")
        return { kind: "plans", plans: [{ id: "skill-plan", name: "One" }] };
      if (alias === "skillManagement" && method === "preview")
        return { id: "skill-plan", name: "One" };
      if (alias === "skillManagement" && method === "install")
        return { status: "installed", skillId: "skill.one" };
      if (alias === "connectorOperations" && method === "resolveSource")
        return { kind: "mcp", plans: [{ id: "mcp-plan", name: "Server" }] };
      if (alias === "connectors" && method === "previewPlan")
        return { kind: "mcp", id: "mcp-plan", name: "Server" };
      if (alias === "connectorOperations" && method === "installPlan")
        return { kind: "mcp", status: "installed" };
      if (alias === "connectors" && method === "servers") return [];
      return undefined;
    },
    stream() {
      throw new Error("No stream in this source-function fixture");
    },
    subscribe() {
      throw new Error("No events in this source-function fixture");
    },
  });
  const f = await toolProviderFixture(
    activate,
    {
      services: Object.fromEntries(
        [
          "skills",
          "skillManagement",
          "conversations",
          "attachments",
          "connectors",
          "connectorOperations",
        ].map((alias) => [alias, handle(alias)]),
      ),
    },
    manifest,
  );
  const context = {
    sessionId,
    runId: "run",
    signal: new AbortController().signal,
  };
  return { ...f, context, calls, resourceId, attachmentId };
}

it("resolves and installs a skill through public services in a conversation workspace without a project", async () => {
  const f = await fixture();
  try {
    await f.invoke(
      "extensions_manage",
      { action: "resolve", source: "C:/skills/one" },
      f.context,
    );
    expect(
      await f.invoke(
        "extensions_manage",
        { action: "install", planId: "skill-plan" },
        f.context,
      ),
    ).toMatchObject({ status: "installed" });
    const install = f.calls.find(
      (call) => call.alias === "skillManagement" && call.method === "install",
    )!;
    expect(install.input).toEqual({
      id: "skill-plan",
      workspaceResource: f.resourceId,
      activation: "enable",
    });
    expect(install.scope).toMatchObject({ sessionId: f.context.sessionId });
    expect(install.scope?.projectId).toBeUndefined();
  } finally {
    await f.close();
  }
});

it("routes connector plans to their owner and lists current workspace skills", async () => {
  const f = await fixture();
  try {
    await f.invoke(
      "extensions_manage",
      { action: "resolve", kind: "mcp", source: "https://example.test/mcp" },
      f.context,
    );
    await f.invoke(
      "extensions_manage",
      { action: "install", planId: "mcp-plan" },
      f.context,
    );
    expect(
      f.calls.find((call) => call.method === "installPlan")?.input,
    ).toEqual({ id: "mcp-plan", scope: "global" });
    expect(
      await f.invoke("extensions_manage", { action: "list" }, f.context),
    ).toMatchObject({ skills: [{ id: "skill.one" }], mcp: [] });
    expect(f.calls.find((call) => call.alias === "skills")?.input).toEqual({
      workspaceResource: f.resourceId,
    });
  } finally {
    await f.close();
  }
});

it.each(["user","tool"] as const)("reads a %s message attachment through the content owner with its continuation offset", async (role) => {
  const f = await fixture(role);
  try {
    expect(
      await f.invoke(
        "attachment_read",
        { attachmentId: f.attachmentId, offset: 24 },
        f.context,
      ),
    ).toEqual({ content: "Document page", nextOffset: null, offset: 24 });
    await expect(f.invoke("attachment_read",{attachmentId:randomUUID()},f.context)).rejects.toThrow(/attachment from this conversation/);
    expect(
      f.calls.find((call) => call.alias === "attachments")?.scope,
    ).toMatchObject({ sessionId: f.context.sessionId });
  } finally {
    await f.close();
  }
});
